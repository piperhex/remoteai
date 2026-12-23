//! Only the last completed input and output on the exact same upstream socket are
//! eligible for omission. Routing and all provider-specific transformations run first.
use super::*;
use std::cell::RefCell;

#[derive(Clone, Copy)]
pub(in crate::local_proxy) enum Target<'a> {
    Official(&'a str),
    Provider(&'a str),
}

#[derive(Default)]
pub(super) struct Transport {
    route: Option<handshake::Route>,
    socket: Option<upstream::Socket>,
    prefix: Option<Prefix>,
    previous: Option<String>,
    sent: Option<Prefix>,
}

thread_local! {
    // Like the LAN key scope, this exists only during one synchronous dispatch. No
    // socket or previous_response_id is shared between clients, even with identical headers.
    static CURRENT: RefCell<Option<Transport>> = const { RefCell::new(None) };
}

pub(in crate::local_proxy) fn active() -> bool {
    CURRENT.with_borrow(Option::is_some)
}

pub(in crate::local_proxy) fn forward(
    target: Target<'_>,
    request: &RequestBuilder,
    body: &Value,
    affinity: Option<&official_affinity::Affinity>,
) -> Option<UpstreamPayload> {
    CURRENT.with_borrow_mut(|state| {
        let state = state.as_mut()?;
        let route = handshake::Route::prepare(request, target, body)?;
        state.forward(route, body, affinity)
    })
}

impl Transport {
    pub(super) fn run<T>(
        &mut self,
        enabled: bool,
        previous: Option<&str>,
        dispatch: impl FnOnce() -> T,
    ) -> T {
        if !enabled {
            *self = Self::default();
            return dispatch();
        }
        self.previous = previous.map(str::to_owned);
        self.sent = None;
        let outer = CURRENT.replace(Some(std::mem::take(self)));
        let result = dispatch();
        *self = CURRENT.replace(outer).unwrap_or_default();
        result
    }

    pub(super) fn completed(&mut self, id: &str, output: &[Value]) {
        self.prefix = self.sent.take().and_then(|mut input| {
            input.append(output)?;
            input.id = id.to_owned();
            Some(input)
        });
    }

    fn connect(&mut self, route: handshake::Route, affinity: Option<&official_affinity::Affinity>) {
        if self
            .route
            .as_ref()
            .is_some_and(|last| last.identity == route.identity)
            && !self.socket.as_ref().is_some_and(upstream::Socket::closed)
        {
            // Refresh metadata for a possible reconnect, retaining any refused upgrade.
            self.route = Some(route);
            return;
        }
        self.socket = None;
        self.prefix = None;
        self.socket = route.open(affinity);
        diagnostic_event(json!({"event":"responses_upgrade","connected":self.socket.is_some()}));
        self.route = Some(route);
    }

    fn prepare(&mut self, input: &[Value]) -> Option<(Prefix, Option<Prefix>)> {
        let mut sent = Prefix::default();
        let prior = self
            .prefix
            .take()
            .filter(|p| self.previous.as_deref() == Some(p.id.as_str()) && input.len() >= p.len);
        let boundary = prior.as_ref().map_or(0, |p| p.len);
        sent.append(&input[..boundary])?;
        let anchor =
            prior.filter(|p| p.digest.clone().finalize() == sent.digest.clone().finalize());
        sent.append(&input[boundary..])?;
        Some((sent, anchor))
    }

    fn forward(
        &mut self,
        route: handshake::Route,
        body: &Value,
        affinity: Option<&official_affinity::Affinity>,
    ) -> Option<UpstreamPayload> {
        self.sent = None;
        self.connect(route, affinity);
        self.socket.as_ref()?;
        let (sent, anchor) = self.prepare(body["input"].as_array()?)?;
        let frame = create_frame(body, anchor.as_ref())?;
        diagnostic_event(json!({"event":"responses_create","incremental":anchor.is_some()}));
        // A definitive opening rejection is the only time we rebuild after writing.
        let mut response = self.socket.as_ref()?.send(frame);
        let rejected = |code| {
            response
                .as_ref()
                .is_ok_and(|events| opening_rejection(events, code))
        };
        if rejected("websocket_connection_limit_reached") {
            self.socket = self.route.as_ref()?.open(affinity);
            response = self.socket.as_ref()?.send(create_frame(body, None)?);
        } else if anchor.is_some() && rejected("previous_response_not_found") {
            response = self.socket.as_ref()?.send(create_frame(body, None)?);
        }
        match response {
            Ok(events) => {
                failover_transport::record(None);
                self.sent = Some(sent);
                Some(events.payload())
            }
            Err(error) => {
                self.route = None;
                self.socket = None;
                // Only NotConnected proves the writer never took the frame. Returning
                // None sends the original complete body through the HTTP pipeline.
                (error.kind() != io::ErrorKind::NotConnected).then(interrupted)
            }
        }
    }
}

/// Build the wire frame from borrowed slices. Large images and tool results in an
/// omitted prefix are neither cloned nor serialized into the outbound frame.
fn create_frame(body: &Value, anchor: Option<&Prefix>) -> Option<String> {
    #[derive(serde::Serialize)]
    struct Create<'a> {
        #[serde(rename = "type")]
        kind: &'static str,
        #[serde(skip_serializing_if = "Option::is_none")]
        previous_response_id: Option<&'a str>,
        input: &'a [Value],
        #[serde(flatten)]
        other: std::collections::BTreeMap<&'a str, &'a Value>,
    }
    let input = body["input"].as_array()?;
    let offset = anchor.map_or(0, |p| p.len);
    let frame = Create {
        kind: "response.create",
        previous_response_id: anchor.map(|p| p.id.as_str()),
        input: input.get(offset..)?,
        other: body
            .as_object()?
            .iter()
            .filter(|(key, _)| !matches!(key.as_str(), "type" | "input" | "previous_response_id"))
            .map(|(key, value)| (key.as_str(), value))
            .collect(),
    };
    serde_json::to_string(&frame).ok()
}

fn opening_rejection(events: &upstream::ResponseEvents, code: &str) -> bool {
    events.first.as_ref().is_some_and(|event| {
        event["type"] == "error" && event["status"] == 400 && event["error"]["code"] == code
    })
}

/// A failed HTTP fallback must not invite the CLI to repeat an already submitted turn.
/// Ordinary HTTP clients keep their existing transport and status handling.
pub(in crate::local_proxy) fn guard_replay(
    send: impl FnOnce() -> Result<UpstreamPayload, String>,
) -> Result<UpstreamPayload, String> {
    let (result, failure) = failover_transport::capture(send);
    if failure.is_some_and(|error| !error.replay_safe) {
        return Ok(interrupted());
    }
    result
}

pub(in crate::local_proxy) fn interrupted() -> UpstreamPayload {
    failover_transport::record_ambiguous_send();
    json_payload(
        400,
        json!({"error": {
            "type":"invalid_request_error", "code":"upstream_disconnected", "message":"client.proxyWebSocket.interrupted"
        }}),
    )
}

#[derive(Default)]
struct Prefix {
    id: String,
    len: usize,
    digest: Sha256,
}

impl Prefix {
    fn append(&mut self, items: &[Value]) -> Option<()> {
        for item in items {
            serde_json::to_writer(&mut self.digest, item).ok()?;
            self.digest.update([0]);
        }
        self.len += items.len();
        Some(())
    }
}

//! Only the last completed input and output on the exact same upstream socket are
//! eligible for omission. Routing and all provider-specific transformations run first.
use super::*;
use std::cell::RefCell;
use upstream::SendFailure;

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
    history_len: usize,
    managed_session: Option<uuid::Uuid>,
    sent: Option<Prefix>,
    control: client::Control,
    probe: Option<Downstream>,
    failure: Option<SendFailure>,
    codex: bool,
}

thread_local! {
    // Like the LAN key scope, this exists only during one synchronous dispatch. No
    // socket or previous_response_id is shared between clients, even with identical headers.
    static CURRENT: RefCell<Option<Transport>> = const { RefCell::new(None) };
}

pub(in crate::local_proxy) fn active() -> bool {
    CURRENT.with_borrow(Option::is_some)
}

/// The WebSocket conversation already expanded the input. Bridges may still need
/// the acknowledged ID to recover non-message state such as function declarations.
pub(in crate::local_proxy) fn expanded_history() -> Option<(String, usize)> {
    CURRENT.with_borrow(|state| {
        let transport = state.as_ref()?;
        Some((transport.previous.clone()?, transport.history_len))
    })
}

/// A client without a thread header may still continue on the same socket.
/// Never put this internal identifier in request headers or a global session.
pub(in crate::local_proxy) fn managed_session() -> Option<uuid::Uuid> {
    CURRENT.with_borrow_mut(|state| {
        let socket = state.as_mut()?;
        Some(
            *socket
                .managed_session
                .get_or_insert_with(uuid::Uuid::new_v4),
        )
    })
}

// Only a local pre-write failure can request this retry. Never trust a
// provider's error code as evidence that it did not receive the request.
pub(super) fn failure() -> Option<SendFailure> {
    CURRENT.with_borrow(|state| state.as_ref().and_then(|transport| transport.failure))
}

pub(super) fn streaming() -> bool {
    CURRENT.with_borrow(|state| {
        state
            .as_ref()
            .is_some_and(|transport| transport.sent.is_some())
    })
}

/// Track the wire ID before delivering response.created. Recovery can hide a
/// replacement response from the CLI while it still owns the original ID.
pub(super) fn created(wire_id: &str) {
    CURRENT.with_borrow_mut(|state| {
        if let Some(sent) = state.as_mut().and_then(|transport| transport.sent.as_mut()) {
            sent.wire_id.get_or_insert_with(|| wire_id.to_owned());
        }
    });
}

/// A provider's incomplete reason alone cannot establish a client interruption.
pub(in crate::local_proxy) fn steered(event: &Value) -> bool {
    let response = &event["response"];
    let Some(id) = response["id"].as_str() else {
        return false;
    };
    if event["type"] != "response.incomplete"
        || response["incomplete_details"]["reason"] != "interrupted"
        || response
            .get("status")
            .is_some_and(|status| status != "incomplete")
        || !event["error"].is_null()
        || !response["error"].is_null()
    {
        return false;
    }
    CURRENT.with_borrow(|state| {
        state.as_ref().is_some_and(|transport| {
            transport.control.was_forwarded()
                && transport.sent.as_ref().and_then(|p| p.wire_id.as_deref()) == Some(id)
        })
    })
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
    pub(super) fn reconnect(&mut self, client: &Downstream) {
        *self = Self {
            probe: Some(client.clone()),
            ..Self::default()
        };
    }

    pub(super) fn run<T>(
        &mut self,
        client: Option<&Downstream>,
        turn: &Turn,
        dispatch: impl FnOnce() -> T,
    ) -> T {
        let Some(client) = client else {
            *self = Self::default();
            return dispatch();
        };
        self.control = client.control.clone();
        self.previous.clone_from(&turn.previous);
        self.codex = cli_retry::supported(&turn.body);
        self.sent = None;
        self.failure = None;
        let outer = CURRENT.replace(Some(std::mem::take(self)));
        let result = dispatch();
        *self = CURRENT.replace(outer).unwrap_or_default();
        self.probe = None;
        result
    }

    pub(super) fn completed(&mut self, id: &str, input_len: usize, output: &[Value]) {
        self.history_len = input_len + output.len();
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
            && !self
                .socket
                .as_ref()
                .is_some_and(|socket| socket.needs_reconnect(Instant::now()))
        {
            // Refresh metadata for a possible reconnect, retaining any refused upgrade.
            self.route = Some(route);
            if self.socket.is_some() {
                if let Some(tracker) = session_http::Tracker::current() {
                    tracker.reused_websocket();
                }
            }
            return;
        }
        self.route = Some(route);
        self.open(affinity);
    }

    fn open(&mut self, affinity: Option<&official_affinity::Affinity>) {
        self.prefix = None;
        self.socket = None;
        let Some(route) = &self.route else { return };
        let result = route.open(affinity, &self.control);
        self.failure = match result {
            Err(handshake::OpenFailure::Disconnected) => Some(SendFailure::Unsent),
            Err(handshake::OpenFailure::Cancelled) => Some(SendFailure::Cancelled),
            _ => None,
        };
        self.socket = result.ok();
        diagnostic_event(json!({
            "event":"responses_upgrade","connected":self.socket.is_some(),
            "unsent":matches!(self.failure, Some(SendFailure::Unsent))
        }));
    }

    fn send(&self, frame: String) -> Option<Result<upstream::ResponseEvents, SendFailure>> {
        let socket = self.socket.as_ref()?;
        if self.control.cancelled()
            || self
                .probe
                .as_ref()
                .is_some_and(|client| client.confirm().is_err())
        {
            return Some(Err(SendFailure::Cancelled));
        }
        Some(socket.send(frame, self.control.clone()))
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
        self.failure = None;
        self.connect(route, affinity);
        if self.socket.is_none() {
            return self.unavailable();
        }
        let (sent, anchor) = self.prepare(body["input"].as_array()?)?;
        let frame = create_frame(body, anchor.as_ref())?;
        diagnostic_event(json!({"event":"responses_create","incremental":anchor.is_some()}));
        // A definitive opening rejection is the only time we rebuild after writing.
        let mut response = self.send(frame)?;
        let rejected = |code| {
            response
                .as_ref()
                .is_ok_and(|events| opening_rejection(events, code))
        };
        // Codex owns its backoff, Retry-After and HTTP fallback budget. Other
        // clients still get the existing single transparent opening retry.
        if !self.codex && rejected(cli_retry::LIMIT) {
            self.open(affinity);
            if self.socket.is_none() {
                return self.unavailable();
            }
            response = self.send(create_frame(body, None)?)?;
        } else if anchor.is_some() && rejected("previous_response_not_found") {
            response = self.send(create_frame(body, None)?)?;
        }
        match response {
            Ok(events) => {
                failover_transport::record(None);
                self.sent = Some(sent);
                Some(events.payload(self.codex))
            }
            Err(error) => {
                self.route = None;
                self.socket = None;
                self.failure = Some(error);
                Some(interrupted())
            }
        }
    }

    fn unavailable(&mut self) -> Option<UpstreamPayload> {
        // Only a rejected upgrade may fall through to a full HTTP request.
        if self.control.cancelled()
            || (self.failure.is_none() && self.probe.as_ref().is_some_and(|c| c.confirm().is_err()))
        {
            self.failure = Some(SendFailure::Cancelled);
        }
        self.failure?;
        self.route = None;
        Some(interrupted())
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
        previous_response_id: anchor.map(|p| p.wire_id.as_deref().unwrap_or(&p.id)),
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
    wire_id: Option<String>,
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

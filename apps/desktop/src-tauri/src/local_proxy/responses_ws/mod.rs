//! One CLI connection owns one conversation history and at most one upstream socket.
//! Every create goes through the existing POST pipeline before deciding what can be elided.
mod budget;
mod cli_retry;
mod client;
mod conversation;
mod copy;
mod handshake;
mod partial;
mod recovery;
mod relay;
mod steering;
mod transport;
mod upstream;

use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use client::Client as Downstream;
use conversation::{Conversation, Turn};
use recovery::Recovery;
use tungstenite::{handshake::derive_accept_key, protocol::Role, Message};

pub(crate) use budget::{LiveBudgets, RetryBudget};
pub(crate) use steering::PendingSteer;
pub(super) use steering::Registry;
pub(super) use transport::{
    active, expanded_history, forward, guard_replay, interrupted, managed_session, steered, Target,
};
pub(super) use upstream::recoverable;

const MAX_MESSAGE: usize = 64 * 1024 * 1024;
const MAX_ITEM_ID_BYTES: usize = 256;
const BETA: &str = "responses_websockets=2026-02-06";

fn terminal(value: &Value) -> bool {
    matches!(
        value["type"].as_str(),
        Some(
            "response.completed"
                | "response.done"
                | "error"
                | "response.failed"
                | "response.incomplete"
                | "response.cancelled"
        )
    )
}

fn socket_config() -> tungstenite::protocol::WebSocketConfig {
    // A single CLI frame can include several images. Use the same bound for a
    // fragmented message and an unfragmented one on both sides of the proxy.
    tungstenite::protocol::WebSocketConfig::default()
        .max_message_size(Some(MAX_MESSAGE))
        .max_frame_size(Some(MAX_MESSAGE))
}

pub(super) fn requested(headers: &[(String, String)]) -> bool {
    header_value(headers, "upgrade").is_some_and(|value| value.eq_ignore_ascii_case("websocket"))
}

fn handshake_key<'a, R: Runtime>(call: &'a ProxyCall<'_, R>) -> Option<&'a str> {
    let header = |name| header_value(&call.headers, name);
    let key = header("sec-websocket-key")?;
    let upgrade = header("connection")?
        .split(',')
        .any(|part| part.trim().eq_ignore_ascii_case("upgrade"));
    // A browser must never be able to spend the loopback client's credentials.
    (call.method == Method::Get
        && is_response_create_endpoint(request_path(&call.url))
        && header("origin").is_none()
        && header("sec-websocket-version") == Some("13")
        && upgrade
        && STANDARD.decode(key).is_ok_and(|bytes| bytes.len() == 16))
    .then_some(key)
}

pub(super) fn serve<R: Runtime>(
    request: Request,
    mut call: ProxyCall<'_, R>,
    key: Option<String>,
    listener: std::sync::Weak<Server>,
) {
    let Some(nonce) = handshake_key(&call) else {
        return respond_payload(request, error_payload(400, "invalid_websocket_handshake"));
    };
    if !websocket_settings::enabled(call.app, call.origin) {
        return respond_payload(request, error_payload(426, "websocket_not_enabled"));
    }
    let accept = derive_accept_key(nonce.as_bytes());
    let Ok(header) = Header::from_bytes("Sec-WebSocket-Accept", accept) else {
        return respond_payload(request, error_payload(400, "invalid_websocket_handshake"));
    };
    let Ok(client) = Downstream::new(request, header) else {
        return;
    };
    call.method = Method::Post;
    call.upgraded = true;
    call.headers = post_headers(call.headers);
    let mut connection = Connection {
        client,
        key,
        listener,
    };
    let mut conversation = Conversation::default();
    while let Ok(frame) = connection.client.read() {
        if connection.authorize(&call).is_err()
            || process(&mut call, &connection, &mut conversation, frame).is_err()
        {
            break;
        }
    }
}

struct Connection {
    client: Downstream,
    key: Option<String>,
    listener: std::sync::Weak<Server>,
}

impl Connection {
    fn authorize<R: Runtime>(&self, call: &ProxyCall<'_, R>) -> relay::Result<()> {
        if self.listener.strong_count() == 0 {
            return Err(tungstenite::Error::ConnectionClosed);
        }
        match call.authorize(false) {
            Ok(current) if current == self.key => return Ok(()),
            Ok(_) => relay::reject(&self.client, 401, "invalid_api_key")?,
            Err(payload) => relay::reject_payload(&self.client, *payload, &call.url)?,
        }
        Err(tungstenite::Error::ConnectionClosed)
    }

    fn dispatch<R: Runtime>(
        &self,
        call: &mut ProxyCall<'_, R>,
        transport: &mut transport::Transport,
        turn: &Turn,
        recovery: &Recovery,
    ) -> relay::Result<relay::Delivery> {
        let socket = &self.client;
        let enabled = websocket_settings::enabled(call.app, call.origin);
        let body = turn.body.to_string().into_bytes();
        if recovery.recovering() {
            self.authorize(call)?;
            if !enabled {
                relay::interrupted(socket, &call.url, recovery.last_disconnect())?;
                return Ok(relay::Delivery::Reported);
            }
            if body.len() > MAX_MESSAGE {
                relay::reject(socket, 400, "context_length_exceeded")?;
                return Ok(relay::Delivery::Reported);
            }
            transport.reconnect(socket);
        }
        let _key = lan_keys::RequestKeyScope::enter(self.key.clone());
        diagnostic_event(json!({
            "event":"request_started", "method":"POST", "path":request_path(&call.url), "transport":"websocket"
        }));
        update_turn_headers(&mut call.headers, &turn.body);
        transport.run(enabled.then_some(socket), turn, || {
            let relay = relay::Relay {
                socket,
                url: &call.url,
                recovery,
                turn,
            };
            call.dispatch(body, turn.tier_override, |payload, session| {
                relay.deliver(payload, session)
            })
        })
    }
}

fn post_headers(headers: Vec<(String, String)>) -> Vec<(String, String)> {
    let mut result = headers
        .into_iter()
        .filter(|(name, value)| {
            let name = name.to_ascii_lowercase();
            if name.starts_with("sec-websocket-")
                || matches!(
                    name.as_str(),
                    "upgrade"
                        | "connection"
                        | "content-length"
                        | "content-encoding"
                        | "accept"
                        | "content-type"
                        | "transfer-encoding"
                )
            {
                return false;
            }
            name != "openai-beta" || !value.starts_with("responses_websockets=")
        })
        .collect::<Vec<_>>();
    result.push(("content-type".to_owned(), "application/json".to_owned()));
    result.push(("accept".to_owned(), "text/event-stream".to_owned()));
    result
}

fn process<R: Runtime>(
    call: &mut ProxyCall<'_, R>,
    connection: &Connection,
    conversation: &mut Conversation,
    frame: client::Incoming,
) -> relay::Result<()> {
    let socket = &connection.client;
    let turn = match conversation.prepare(frame, call.tier_override()) {
        Ok(turn) => turn,
        Err(code) => return relay::reject(socket, 400, code),
    };
    if turn.prewarm {
        // Never turn generate:false into a billable HTTP request. Preserve even the initial
        // developer message, which the CLI omits from its first incremental user request.
        let id = format!("resp_{}", uuid::Uuid::new_v4().simple());
        relay::prewarm(socket, &id)?;
        conversation.commit(turn, id, Vec::new());
        return Ok(());
    }
    generate(call, connection, conversation, turn)
}

fn generate<R: Runtime>(
    call: &mut ProxyCall<'_, R>,
    connection: &Connection,
    conversation: &mut Conversation,
    mut turn: Turn,
) -> relay::Result<()> {
    let socket = &connection.client;
    let key = steering::metadata(call, &turn.body);
    let mut recovery = Recovery::new(key.as_ref().and_then(|key| key.budget(call)));
    let _registration = steering::register(call, key, &socket.control);
    loop {
        let _scope =
            current_diagnostic_context().map(|current| DiagnosticScope::enter(current.path));
        let delivery = connection.dispatch(call, &mut conversation.transport, &turn, &recovery)?;
        match delivery {
            // Never process a queued create on the retired client connection.
            relay::Delivery::ClientRetry => return Err(tungstenite::Error::ConnectionClosed),
            relay::Delivery::Complete(id, output) => {
                if recovery.recovering() && !socket.control.steer.is_cancelled() {
                    diagnostic_event(json!({"event":"responses_recovery_completed"}));
                }
                conversation.commit(turn, id, output);
                return Ok(());
            }
            relay::Delivery::Reported => {
                if socket.control.steer.is_cancelled() {
                    // No trusted terminal exists for this interrupted wire.
                    conversation.transport = transport::Transport::default();
                }
                return Ok(());
            }
            relay::Delivery::Stopped(stopped) => {
                return conversation.stopped(socket, turn, stopped);
            }
            relay::Delivery::Retry(retry) => {
                let Some(delay) = recovery.prepare(&mut turn, retry) else {
                    return relay::interrupted(socket, &call.url, recovery.last_disconnect());
                };
                // All session guards and history leases ended with dispatch.
                if let Err(error) = socket.wait(delay) {
                    if socket.control.steer.is_cancelled() && !socket.control.closed.is_cancelled()
                    {
                        return conversation.stopped(socket, turn, relay::Stopped::default());
                    }
                    return Err(error);
                }
            }
        }
    }
}

const TURN_METADATA: &str = "x-codex-turn-metadata";

fn turn_metadata(body: &Value) -> Option<&str> {
    body["client_metadata"][TURN_METADATA]
        .as_str()
        .filter(|raw| raw.len() <= 8192 && reqwest::header::HeaderValue::from_str(raw).is_ok())
}

// The upgrade belongs to the first turn. Later frames can be new user turns on
// that same connection. Never use stale affinity or request IDs on an HTTP fallback.
fn update_turn_headers(headers: &mut Vec<(String, String)>, body: &Value) {
    const REQUEST: &str = "x-client-request-id";
    headers.retain(|(name, _)| !name.eq_ignore_ascii_case(TURN_METADATA));
    if let Some(value) = turn_metadata(body) {
        headers.push((TURN_METADATA.into(), value.to_owned()));
    }
    if let Some((_, id)) = headers
        .iter_mut()
        .find(|(key, _)| key.eq_ignore_ascii_case(REQUEST))
    {
        *id = uuid::Uuid::new_v4().to_string();
    }
}

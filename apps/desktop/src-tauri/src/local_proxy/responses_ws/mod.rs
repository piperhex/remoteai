//! One CLI connection owns one conversation history and at most one upstream socket.
//! Every create goes through the existing POST pipeline before deciding what can be elided.
mod client;
mod conversation;
mod copy;
mod handshake;
mod partial;
mod recovery;
mod relay;
mod transport;
mod upstream;

use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use client::Client as Downstream;
use conversation::{Conversation, Turn};
use recovery::Recovery;
use tungstenite::{handshake::derive_accept_key, protocol::Role, Message, WebSocket};

pub(super) use transport::{active, forward, guard_replay, interrupted, Target};
pub(super) use upstream::recoverable;

const MAX_MESSAGE: usize = 64 * 1024 * 1024;
const BETA: &str = "responses_websockets=2026-02-06";
type ClientSocket = WebSocket<Box<dyn tiny_http::ReadWrite + Send>>;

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
    let stream = request.upgrade("websocket", Response::empty(101).with_header(header));
    let socket = WebSocket::from_raw_socket(stream, Role::Server, Some(socket_config()));
    call.method = Method::Post;
    call.upgraded = true;
    call.headers = post_headers(call.headers);
    let connection = Connection {
        client: Downstream::new(socket),
        key,
        listener,
    };
    let mut conversation = Conversation::default();
    while let Ok(text) = connection.client.read() {
        if connection.authorize(&call).is_err()
            || process(&mut call, &connection, &mut conversation, &text).is_err()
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
                relay::interrupted(socket, &call.url)?;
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
        transport.run(enabled, turn.previous.as_deref(), || {
            let relay = relay::Relay {
                socket,
                url: &call.url,
                recovery,
            };
            call.dispatch(body, |payload, session| relay.deliver(payload, session))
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
    text: &str,
) -> relay::Result<()> {
    let socket = &connection.client;
    let mut turn = match conversation.prepare(text) {
        Ok(Some(turn)) => turn,
        Ok(None) => return Ok(()),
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
    let mut recovery = Recovery::default();
    loop {
        let _scope =
            current_diagnostic_context().map(|current| DiagnosticScope::enter(current.path));
        let delivery = connection.dispatch(call, &mut conversation.transport, &turn, &recovery)?;
        match delivery {
            relay::Delivery::Complete(id, output) => {
                if recovery.recovering() {
                    diagnostic_event(json!({"event":"responses_recovery_completed"}));
                }
                conversation.commit(turn, id, output);
                return Ok(());
            }
            relay::Delivery::Reported => return Ok(()),
            relay::Delivery::Retry(retry) => {
                let Some(delay) = recovery.prepare(&mut turn, retry) else {
                    return relay::interrupted(socket, &call.url);
                };
                // The synchronous worker owns only this connection during backoff.
                // All session guards and history leases ended with dispatch.
                thread::sleep(delay);
                socket.confirm()?;
            }
        }
    }
}
// The upgrade belongs to the first turn. Later frames can be new user turns on
// that same connection. Never use stale affinity or request IDs on an HTTP fallback.
fn update_turn_headers(headers: &mut Vec<(String, String)>, body: &Value) {
    const TURN: &str = "x-codex-turn-metadata";
    const REQUEST: &str = "x-client-request-id";
    let metadata = &body["client_metadata"];
    let supplied = metadata[TURN]
        .as_str()
        .filter(|raw| raw.len() <= 8192 && reqwest::header::HeaderValue::from_str(raw).is_ok());
    headers.retain(|(name, _)| !name.eq_ignore_ascii_case(TURN));
    if let Some(value) = supplied {
        headers.push((TURN.into(), value.to_owned()));
    }
    if let Some((_, id)) = headers
        .iter_mut()
        .find(|(key, _)| key.eq_ignore_ascii_case(REQUEST))
    {
        *id = uuid::Uuid::new_v4().to_string();
    }
}

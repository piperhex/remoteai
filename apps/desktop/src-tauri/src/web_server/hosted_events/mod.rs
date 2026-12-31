//! Same-origin push for the authenticated hosted desktop. The access key travels only in
//! the first private frame, never in the URL or the negotiated protocol.
use super::{direct_loopback_request, header, request_header, respond_text, WebRequestSecurity};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::sync::Arc;
use tauri::{AppHandle, Runtime};
use tiny_http::{Method, Request, Response, StatusCode};
use tokio::sync::Semaphore;
use tokio_tungstenite::WebSocketStream;
use tokio_util::sync::CancellationToken;
use tungstenite::{
    handshake::derive_accept_key,
    protocol::{Role, WebSocketConfig},
};

mod connection;
mod subscription;
#[cfg(test)]
mod tests;

pub(super) const PATH: &str = "/api/v1/hosted-events";
const MAX_CONNECTIONS: usize = 64;
const MAX_SUBSCRIBE_BYTES: usize = 128 * 1024;

#[derive(Clone)]
pub(super) struct ServerLifetime {
    closed: CancellationToken,
    capacity: Arc<Semaphore>,
}

impl Default for ServerLifetime {
    fn default() -> Self {
        Self {
            closed: CancellationToken::new(),
            capacity: Arc::new(Semaphore::new(MAX_CONNECTIONS)),
        }
    }
}

impl ServerLifetime {
    /// Rotation of the LAN key also terminates already-authenticated sockets.
    pub(super) fn shutdown(&self) {
        self.closed.cancel();
    }

    pub(super) fn accept<R: Runtime>(
        self,
        app: AppHandle<R>,
        request: Request,
        security: &WebRequestSecurity,
    ) {
        let expected = match access(&request, security) {
            Ok(expected) => expected,
            Err(status) => return respond_text(request, status, "Forbidden"),
        };
        let Some(accept) = handshake(&request) else {
            return respond_text(request, StatusCode(400), "Invalid WebSocket request");
        };
        let Ok(permit) = self.capacity.try_acquire_owned() else {
            return respond_text(request, StatusCode(503), "Service unavailable");
        };
        let response = Response::empty(101).with_header(header("Sec-WebSocket-Accept", &accept));
        let Ok((tcp, buffered, guard)) = request.upgrade_tcp("websocket", response) else {
            return;
        };
        if tcp.set_nonblocking(true).is_err() || tcp.set_nodelay(true).is_err() {
            return;
        }
        tauri::async_runtime::spawn(async move {
            let (_guard, _permit) = (guard, permit);
            let Ok(tcp) = tokio::net::TcpStream::from_std(tcp) else {
                return;
            };
            let mut config = WebSocketConfig::default();
            config.max_message_size = Some(MAX_SUBSCRIBE_BYTES);
            config.max_frame_size = Some(MAX_SUBSCRIBE_BYTES);
            let wire =
                WebSocketStream::from_partially_read(tcp, buffered, Role::Server, Some(config))
                    .await;
            tokio::select! {
                biased;
                _ = self.closed.cancelled() => {}
                _ = connection::serve(app, wire, expected.as_deref()) => {}
            }
        });
    }
}

fn access(
    request: &Request,
    security: &WebRequestSecurity,
) -> Result<Option<Arc<str>>, StatusCode> {
    if !unique(request, "Origin")
        || !unique(request, "Host")
        || !security.same_origin_request(request)
    {
        return Err(StatusCode(403));
    }
    if security.public_origin.is_none() && direct_loopback_request(request) {
        return Ok(None);
    }
    security
        .lan_api_key
        .clone()
        .map(Some)
        .ok_or(StatusCode(401))
}

fn unique(request: &Request, name: &str) -> bool {
    request
        .headers()
        .iter()
        .filter(|h| h.field.as_str().as_str().eq_ignore_ascii_case(name))
        .count()
        == 1
}

fn handshake(request: &Request) -> Option<String> {
    if request.method() != &Method::Get
        || request.url() != PATH
        || !unique(request, "Sec-WebSocket-Key")
        || !unique(request, "Sec-WebSocket-Version")
        || request_header(request, "Sec-WebSocket-Version")? != "13"
        || !request_header(request, "Upgrade")?.eq_ignore_ascii_case("websocket")
        || !request_header(request, "Connection")?
            .split(',')
            .any(|v| v.trim().eq_ignore_ascii_case("upgrade"))
    {
        return None;
    }
    let key = request_header(request, "Sec-WebSocket-Key")?.trim();
    (STANDARD.decode(key).ok()?.len() == 16).then(|| derive_accept_key(key.as_bytes()))
}

//! The async task owns the socket, including idle ping/pong and disconnect handling.
//! The blocking proxy worker reads one event at a time with bounded backpressure.
use super::*;
use futures_util::{SinkExt, StreamExt};
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::WebSocketStream;

type Wire = WebSocketStream<reqwest::Upgraded>;
type Events = mpsc::Receiver<Value>;

pub(super) struct Socket(mpsc::Sender<RequestFrame>);

struct RequestFrame {
    message: Message,
    accepted: oneshot::Sender<()>,
    first_timeout: Duration,
    idle: Option<Duration>,
    events: mpsc::Sender<Value>,
}

impl Socket {
    pub(super) async fn start(stream: reqwest::Upgraded) -> Self {
        let mut socket = Wire::from_raw_socket(stream, Role::Client, Some(socket_config())).await;
        let (sender, mut requests) = mpsc::channel(1);
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    biased;
                    // Process a close already received before accepting another turn.
                    message = socket.next() => match message {
                        Some(Ok(Message::Ping(_) | Message::Pong(_))) => {
                            if socket.flush().await.is_err() { break; }
                        }
                        _ => break,
                    },
                    request = requests.recv() => {
                        let Some(request) = request else { break };
                        if !exchange(&mut socket, request).await { break; }
                    }
                }
            }
        });
        Self(sender)
    }

    pub(super) fn closed(&self) -> bool {
        self.0.is_closed()
    }

    pub(super) fn send(&self, body: String) -> io::Result<ResponseEvents> {
        let (events, mut rx) = mpsc::channel(2);
        let (accepted, receipt) = oneshot::channel();
        let request = RequestFrame {
            message: Message::Text(body.into()),
            accepted,
            first_timeout: response_header_timeout::current(),
            idle: sse_idle_timeout::current(),
            events,
        };
        self.0
            .blocking_send(request)
            .map_err(|_| io::ErrorKind::NotConnected)?;
        // An idle close may also win the select after enqueueing but before the first write.
        receipt
            .blocking_recv()
            .map_err(|_| io::ErrorKind::NotConnected)?;
        // Past this point an error cannot establish whether the server ran the request.
        let first = rx.blocking_recv().ok_or(io::ErrorKind::UnexpectedEof)?;
        Ok(ResponseEvents {
            first: Some(first),
            rx,
            buffer: io::Cursor::default(),
            done: false,
        })
    }
}

async fn exchange(socket: &mut Wire, request: RequestFrame) -> bool {
    if request.accepted.send(()).is_err() {
        return false;
    }
    let send = tokio::time::timeout(UPSTREAM_UPLOAD_IDLE_TIMEOUT, socket.send(request.message));
    if !matches!(send.await, Ok(Ok(()))) {
        return false;
    }
    let mut timeout = Some(request.first_timeout);
    loop {
        let next = async {
            match timeout {
                Some(duration) => tokio::time::timeout(duration, receive(socket))
                    .await
                    .ok()
                    .flatten(),
                None => receive(socket).await,
            }
        };
        let value = tokio::select! {
            result = next => result,
            _ = request.events.closed() => return false,
        };
        let Some(value) = value else { return false };
        timeout = request.idle;
        let finished = terminal(&value);
        if request.events.send(value).await.is_err() {
            return false;
        }
        if finished {
            return true;
        }
    }
}

async fn receive(socket: &mut Wire) -> Option<Value> {
    loop {
        match socket.next().await?.ok()? {
            Message::Text(text) => return serde_json::from_str(&text).ok(),
            Message::Binary(bytes) => return serde_json::from_slice(&bytes).ok(),
            Message::Ping(_) | Message::Pong(_) => socket.flush().await.ok()?,
            _ => return None,
        }
    }
}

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

pub(super) struct ResponseEvents {
    pub(super) first: Option<Value>,
    rx: Events,
    buffer: io::Cursor<Vec<u8>>,
    done: bool,
}

impl ResponseEvents {
    pub(super) fn payload(mut self) -> UpstreamPayload {
        // Explicit opening authentication/quota rejections participate in the same account
        // rotation as HTTP. A failure after output starts must only be streamed to the CLI.
        if let Some(event) = self.first.as_mut().filter(|event| event["type"] == "error") {
            if let Some(status @ (401 | 403 | 429)) = event["status"].as_u64() {
                return json_payload(status as u16, event.take());
            }
        }
        UpstreamPayload {
            status: 200,
            content_type: Some("text/event-stream".into()),
            response_headers: Vec::new(),
            body: UpstreamBody::Streaming(Box::new(self)),
            token_usage_service_tier: None,
            token_usage_account: None,
        }
    }
}

impl Read for ResponseEvents {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        if out.is_empty() {
            return Ok(0);
        }
        if self.buffer.position() as usize == self.buffer.get_ref().len() {
            if self.done {
                return Ok(0);
            }
            let event = self
                .first
                .take()
                .or_else(|| self.rx.blocking_recv())
                .ok_or(io::ErrorKind::UnexpectedEof)?;
            self.done = terminal(&event);
            self.buffer = io::Cursor::new(format!("data: {event}\n\n").into_bytes());
        }
        self.buffer.read(out)
    }
}

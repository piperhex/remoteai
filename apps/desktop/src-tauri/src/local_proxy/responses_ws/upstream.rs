//! The async task owns the socket, including idle ping/pong and disconnect handling.
//! The blocking proxy worker reads one event at a time with bounded backpressure.
use super::*;
use futures_util::{SinkExt, StreamExt};
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::WebSocketStream;

type Wire = WebSocketStream<reqwest::Upgraded>;
type Events = mpsc::Receiver<io::Result<Value>>;

pub(super) struct Socket(mpsc::Sender<RequestFrame>);

// A socket can report NotConnected even after the writer accepted the request.
// Only the handoff, never the OS error kind, can establish that a fallback is safe.
pub(super) enum SendFailure {
    Unsent,
    Cancelled,
    Ambiguous,
}

struct RequestFrame {
    message: Message,
    accepted: oneshot::Sender<()>,
    first_timeout: Duration,
    idle: Option<Duration>,
    events: mpsc::Sender<io::Result<Value>>,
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
                        Some(Ok(frame)) if blank(&frame) => {}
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

    pub(super) fn send(&self, body: String) -> Result<ResponseEvents, SendFailure> {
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
            .map_err(|_| SendFailure::Unsent)?;
        // An idle close may also win the select after enqueueing but before the first write.
        receipt.blocking_recv().map_err(|_| SendFailure::Unsent)?;
        // Past this point an error cannot establish whether the server ran the request.
        let first = next_event(&mut rx).map_err(|_| SendFailure::Ambiguous)?;
        Ok(ResponseEvents {
            first: Some(first),
            rx,
            buffer: io::Cursor::default(),
            done: false,
        })
    }
}

fn next_event(rx: &mut Events) -> io::Result<Value> {
    rx.blocking_recv()
        .unwrap_or_else(|| {
            Err(io::Error::new(
                io::ErrorKind::BrokenPipe,
                "ws_worker_stopped",
            ))
        })
        .inspect_err(|error| {
            // This runs on the request worker, where the per-turn diagnostic scope is available.
            diagnostic_event(json!({
                "event":"responses_socket_error", "kind":format!("{:?}",error.kind()),
                "cause":error.to_string()
            }));
        })
}

async fn exchange(socket: &mut Wire, request: RequestFrame) -> bool {
    if request.accepted.send(()).is_err() {
        return false;
    }
    let send = tokio::time::timeout(UPSTREAM_UPLOAD_IDLE_TIMEOUT, socket.send(request.message))
        .await
        .map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "ws_upload_timeout"))
        .and_then(|sent| sent.map_err(socket_error));
    if let Err(error) = send {
        let _ = request.events.send(Err(error)).await;
        return false;
    }
    let mut timeout = Some(request.first_timeout);
    let mut phase = "ws_first_event_timeout";
    loop {
        let next = async {
            match timeout {
                Some(duration) => tokio::time::timeout(duration, receive(socket))
                    .await
                    .unwrap_or_else(|_| Err(io::Error::new(io::ErrorKind::TimedOut, phase))),
                None => receive(socket).await,
            }
        };
        let value = tokio::select! {
            result = next => result,
            _ = request.events.closed() => return false,
        };
        timeout = request.idle;
        phase = "ws_event_idle_timeout";
        let failed = value.is_err();
        let finished = value.as_ref().is_ok_and(terminal);
        if request.events.send(value).await.is_err() || failed {
            return false;
        }
        if finished {
            return true;
        }
    }
}

fn blank(frame: &Message) -> bool {
    match frame {
        Message::Text(text) => text.as_bytes().iter().all(u8::is_ascii_whitespace),
        Message::Binary(bytes) => bytes.iter().all(u8::is_ascii_whitespace),
        _ => false,
    }
}

async fn receive(socket: &mut Wire) -> io::Result<Value> {
    loop {
        let frame = socket
            .next()
            .await
            .ok_or_else(|| io::Error::new(io::ErrorKind::UnexpectedEof, "ws_no_terminal_event"))?
            .map_err(socket_error)?;
        // An empty keepalive is not a response and must not extend the event deadline.
        if blank(&frame) {
            continue;
        }
        let data: &[u8] = match &frame {
            Message::Text(text) => text.as_bytes(),
            Message::Binary(bytes) => bytes,
            Message::Ping(_) | Message::Pong(_) => {
                socket.flush().await.map_err(socket_error)?;
                continue;
            }
            Message::Close(close) => {
                let code = close.as_ref().map_or(1005, |close| u16::from(close.code));
                return Err(io::Error::new(
                    io::ErrorKind::ConnectionAborted,
                    Closed(code),
                ));
            }
            Message::Frame(_) => {
                return Err(io::Error::new(io::ErrorKind::InvalidData, "ws_frame"))
            }
        };
        return serde_json::from_slice(data)
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "ws_invalid_json"));
    }
}

fn socket_error(error: tungstenite::Error) -> io::Error {
    use io::ErrorKind;
    use tungstenite::{error::ProtocolError, Error};
    // Keep peer-controlled close reasons, frame contents and transport details out of logs.
    let (kind, cause) = match error {
        Error::Io(error) => (error.kind(), "ws_io"),
        Error::ConnectionClosed | Error::AlreadyClosed => (ErrorKind::BrokenPipe, "ws_closed"),
        Error::Protocol(ProtocolError::ResetWithoutClosingHandshake) => {
            (ErrorKind::ConnectionReset, "ws_reset_without_close")
        }
        Error::Protocol(_) => (ErrorKind::InvalidData, "ws_protocol"),
        Error::Capacity(_) => (ErrorKind::InvalidData, "ws_capacity"),
        Error::Utf8(_) => (ErrorKind::InvalidData, "ws_utf8"),
        Error::Tls(_) => (ErrorKind::InvalidData, "ws_tls"),
        _ => (ErrorKind::Other, "ws_transport"),
    };
    io::Error::new(kind, cause)
}

#[derive(Debug, thiserror::Error)]
#[error("ws_close_{0}")]
struct Closed(u16);

#[derive(Debug, thiserror::Error)]
#[error("{0}")]
struct Disconnected(io::Error);

fn stream_error(error: io::Error) -> io::Error {
    use io::ErrorKind;
    let transient = match error.get_ref().and_then(|e| e.downcast_ref::<Closed>()) {
        Some(Closed(code)) => {
            matches!(*code, 1000 | 1001 | 1005 | 1006 | 1011 | 1012 | 1013 | 1014)
        }
        None => matches!(
            error.kind(),
            ErrorKind::UnexpectedEof
                | ErrorKind::ConnectionReset
                | ErrorKind::ConnectionAborted
                | ErrorKind::BrokenPipe
                | ErrorKind::TimedOut
                | ErrorKind::NotConnected
        ),
    };
    if transient {
        io::Error::new(error.kind(), Disconnected(error))
    } else {
        error
    }
}

/// HTTP fallback errors and protocol failures do not authorize WS continuation.
pub(in crate::local_proxy) fn recoverable(error: &io::Error) -> bool {
    error
        .get_ref()
        .is_some_and(|cause| cause.is::<Disconnected>())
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
            let event = match self.first.take() {
                Some(event) => event,
                None => next_event(&mut self.rx).map_err(stream_error)?,
            };
            self.done = terminal(&event);
            self.buffer = io::Cursor::new(format!("data: {event}\n\n").into_bytes());
        }
        self.buffer.read(out)
    }
}

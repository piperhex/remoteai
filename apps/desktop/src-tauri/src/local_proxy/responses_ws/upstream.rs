//! The async task owns the socket, including idle ping/pong and disconnect handling.
//! The blocking proxy worker reads one event at a time with bounded backpressure.
use super::*;
use futures_util::{SinkExt, StreamExt};
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::WebSocketStream;

#[cfg(test)]
mod tests;

type Wire = WebSocketStream<reqwest::Upgraded>;
type Inbound<'a> = futures_util::stream::SplitStream<&'a mut Wire>;
type Events = mpsc::Receiver<io::Result<Value>>;

pub(super) struct Socket {
    requests: mpsc::Sender<RequestFrame>,
    opened: Instant,
}

// A socket can report NotConnected even after the writer accepted the request.
// Only the handoff, never the OS error kind, can establish that a fallback is safe.
#[derive(Clone, Copy)]
pub(super) enum SendFailure {
    Unsent,
    Cancelled,
    Ambiguous(Option<DisconnectReason>),
}

/// Only a local classification may cross the GUI boundary. A peer's close
/// reason can include arbitrary text, credentials or private request data.
#[derive(Clone, Copy, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum DisconnectReason {
    ServiceRestart,
    TryLater,
    Timeout,
    InvalidReply,
    ConnectionClosed,
}

/// Only the local control path can signal these stops. A peer disconnect or
/// an ordinary request timeout after submission remains ambiguous.
#[derive(Debug, thiserror::Error)]
enum SteeringStop {
    #[error("ws_upload_cancelled")]
    Upload,
    #[error("ws_interrupt_timeout")]
    Timeout,
}

struct RequestFrame {
    message: Message,
    accepted: oneshot::Sender<()>,
    response: Exchange,
}

struct Exchange {
    control: client::Control,
    first_timeout: Duration,
    idle: Option<Duration>,
    events: mpsc::Sender<io::Result<Value>>,
}

impl Socket {
    pub(super) async fn start(stream: reqwest::Upgraded) -> Self {
        let mut socket = Wire::from_raw_socket(stream, Role::Client, Some(socket_config())).await;
        let (requests, mut incoming) = mpsc::channel(1);
        let opened = Instant::now();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    biased;
                    // Process a close already received before accepting another turn.
                    message = socket.next() => match message {
                        Some(Ok(Message::Ping(_) | Message::Pong(_))) => {
                            if socket.flush().await.is_err() { break; }
                        }
                        Some(Ok(frame)) if blank(&frame) || late_ack(&frame) => {}
                        _ => break,
                    },
                    request = incoming.recv() => {
                        let Some(request) = request else { break };
                        if !exchange(&mut socket, request).await { break; }
                    }
                }
            }
        });
        Self { requests, opened }
    }

    /// Leave a minute before the service's one-hour limit. Only check at a
    /// create boundary: never interrupt an active response to rotate a socket.
    pub(super) fn needs_reconnect(&self, now: Instant) -> bool {
        const MAX_REUSE: Duration = Duration::from_secs(59 * 60);
        self.requests.is_closed() || now.duration_since(self.opened) >= MAX_REUSE
    }

    pub(super) fn send(
        &self,
        body: String,
        control: client::Control,
    ) -> Result<ResponseEvents, SendFailure> {
        let (events, mut rx) = mpsc::channel(2);
        let (accepted, receipt) = oneshot::channel();
        let request = RequestFrame {
            message: Message::Text(body.into()),
            accepted,
            response: Exchange {
                control,
                first_timeout: response_header_timeout::current(),
                idle: sse_idle_timeout::current(),
                events,
            },
        };
        self.requests
            .blocking_send(request)
            .map_err(|_| SendFailure::Unsent)?;
        // An idle close may also win the select after enqueueing but before the first write.
        receipt.blocking_recv().map_err(|_| SendFailure::Unsent)?;
        // A resumed generation can be interrupted using the original visible ID
        // before the new wire returns even its first event. Never replay this create.
        let first = next_event(&mut rx).map_err(|error| {
            if error
                .get_ref()
                .is_some_and(|cause| cause.is::<SteeringStop>())
            {
                SendFailure::Cancelled
            } else {
                SendFailure::Ambiguous(disconnect_reason(&error))
            }
        })?;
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
    let response = request.response;
    let upload = tokio::time::timeout(UPSTREAM_UPLOAD_IDLE_TIMEOUT, socket.send(request.message));
    let sent = tokio::select! {
        biased;
        _ = response.control.closed.cancelled() => return false,
        _ = response.control.steer.cancelled() => {
            Err(io::Error::new(io::ErrorKind::ConnectionAborted, SteeringStop::Upload))
        }
        result = upload => result.map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "ws_upload_timeout"))
            .and_then(|sent| sent.map_err(socket_error)),
    };
    if let Err(error) = sent {
        drop(response.events.send(Err(error)).await);
        return false;
    }
    let (sink, stream) = socket.split();
    let (identified, target) = oneshot::channel();
    let relay = relay_events(stream, identified, &response);
    let terminal = tokio::select! {
        biased;
        _ = response.control.closed.cancelled() => return false,
        _ = response.events.closed() => return false,
        error = steer(sink, target, &response.control) => Err(error),
        event = relay => event,
    };
    let reusable = terminal.is_ok();
    response.events.send(terminal).await.is_ok() && reusable
}

/// Race this future against the whole exchange, including a blocked event send.
/// The deadline covers waiting for the real response ID, sending, and termination.
/// A stream of deltas or an acknowledgement alone cannot keep the old turn alive.
async fn steer(
    mut sink: futures_util::stream::SplitSink<&mut Wire, Message>,
    target: oneshot::Receiver<String>,
    control: &client::Control,
) -> io::Error {
    const INTERRUPT_TIMEOUT: Duration = Duration::from_secs(2);
    control.steer.cancelled().await;
    let deadline = tokio::time::Instant::now() + INTERRUPT_TIMEOUT;
    let send = async {
        let id = target
            .await
            .map_err(|_| io::Error::from(io::ErrorKind::BrokenPipe))?;
        let event =
            json!({"type":"response.interrupt","response_id":id,"mode":"discard_partial_items"});
        sink.send(Message::Text(event.to_string().into()))
            .await
            .map_err(socket_error)?;
        control.forwarded();
        Ok(())
    };
    if let Ok(Err(error)) = tokio::time::timeout_at(deadline, send).await {
        return error;
    }
    tokio::time::sleep_until(deadline).await;
    io::Error::new(io::ErrorKind::TimedOut, SteeringStop::Timeout)
}

async fn relay_events(
    mut stream: Inbound<'_>,
    identified: oneshot::Sender<String>,
    response: &Exchange,
) -> io::Result<Value> {
    let mut identified = Some(identified);
    let mut response_id = None;
    let mut timeout = Some(response.first_timeout);
    let mut phase = "ws_first_event_timeout";
    loop {
        let next = receive(&mut stream, response_id.as_deref(), &response.control);
        let value = match timeout {
            Some(duration) => tokio::time::timeout(duration, next)
                .await
                .map_err(|_| io::Error::new(io::ErrorKind::TimedOut, phase))??,
            None => next.await?,
        };
        if terminal(&value) {
            return Ok(value);
        }
        if let Some(id) = created_id(&value) {
            if let Some(sender) = identified.take() {
                response_id = Some(id.to_owned());
                // The control future is dropped when a response ends.
                drop(sender.send(id.to_owned()));
            }
        }
        response
            .events
            .send(Ok(value))
            .await
            .map_err(|_| io::ErrorKind::BrokenPipe)?;
        timeout = response.idle;
        phase = "ws_event_idle_timeout";
    }
}

fn created_id(value: &Value) -> Option<&str> {
    if value["type"] != "response.created" {
        return None;
    }
    value["response"]["id"].as_str().filter(|id| !id.is_empty())
}

fn is_ack(value: &Value) -> bool {
    matches!(
        value["type"].as_str(),
        Some("response.interrupt.accepted" | "response.interrupt.failed")
    )
}

fn late_ack(frame: &Message) -> bool {
    let bytes = match frame {
        Message::Text(text) => text.as_bytes(),
        Message::Binary(bytes) => bytes.as_ref(),
        _ => return false,
    };
    serde_json::from_slice::<Value>(bytes).is_ok_and(|value| is_ack(&value))
}

fn blank(frame: &Message) -> bool {
    match frame {
        Message::Text(text) => text.as_bytes().iter().all(u8::is_ascii_whitespace),
        Message::Binary(bytes) => bytes.iter().all(u8::is_ascii_whitespace),
        _ => false,
    }
}

async fn receive(
    socket: &mut Inbound<'_>,
    id: Option<&str>,
    control: &client::Control,
) -> io::Result<Value> {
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
            Message::Ping(_) | Message::Pong(_) => continue,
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
        let event: Value = serde_json::from_slice(data)
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "ws_invalid_json"))?;
        if is_ack(&event)
            && (!control.was_forwarded() || id.is_none() || event["response_id"].as_str() != id)
        {
            continue;
        }
        return validate_event(event, id, control);
    }
}

fn validate_event(event: Value, id: Option<&str>, control: &client::Control) -> io::Result<Value> {
    let Some(id) = id else { return Ok(event) };
    let response_id = event.pointer("/response/id");
    let mismatched = match event["type"].as_str() {
        Some("response.created" | "response.completed" | "response.done") => response_id
            .and_then(Value::as_str)
            .is_some_and(|actual| actual != id),
        Some("response.output_item.interrupted" | "response.interrupt.accepted") => {
            [event.get("response_id"), response_id]
                .into_iter()
                .flatten()
                .any(|actual| actual != id)
        }
        _ => false,
    };
    if mismatched {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "ws_mismatched_response",
        ));
    }
    // Some compatible providers reject unknown commands with a generic 400.
    // Only an explicit unsupported event after the interrupt write is attributable
    // to that command. Preserve all ordinary provider errors and opening rejections.
    if event["type"] == "error"
        && event["status"] == 400
        && event["error"]["code"] == "unsupported_event"
        && event.get("response_id").is_none_or(|actual| actual == id)
        && control.was_forwarded()
    {
        return Ok(json!({"type":"response.interrupt.failed","response_id":id}));
    }
    Ok(event)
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

pub(super) fn disconnect_reason(error: &io::Error) -> Option<DisconnectReason> {
    use io::ErrorKind;
    let error = error
        .get_ref()
        .and_then(|cause| cause.downcast_ref::<Disconnected>())
        .map_or(error, |inner| &inner.0);
    match error
        .get_ref()
        .and_then(|cause| cause.downcast_ref::<Closed>())
    {
        Some(Closed(1012)) => return Some(DisconnectReason::ServiceRestart),
        Some(Closed(1013)) => return Some(DisconnectReason::TryLater),
        _ => {}
    }
    match error.kind() {
        ErrorKind::TimedOut => Some(DisconnectReason::Timeout),
        ErrorKind::InvalidData => Some(DisconnectReason::InvalidReply),
        ErrorKind::UnexpectedEof
        | ErrorKind::ConnectionReset
        | ErrorKind::ConnectionAborted
        | ErrorKind::BrokenPipe
        | ErrorKind::NotConnected => Some(DisconnectReason::ConnectionClosed),
        _ => None,
    }
}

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

pub(super) struct ResponseEvents {
    pub(super) first: Option<Value>,
    rx: Events,
    buffer: io::Cursor<Vec<u8>>,
    done: bool,
}

impl ResponseEvents {
    pub(super) fn payload(mut self, codex: bool) -> UpstreamPayload {
        // Codex checks the connection limit code before the HTTP status. Preserve
        // its Retry-After headers while keeping normal auth and quota rotation.
        if let Some(event) = self.first.as_mut().filter(|event| {
            event["type"] == "error" && !(codex && event["error"]["code"] == cli_retry::LIMIT)
        }) {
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

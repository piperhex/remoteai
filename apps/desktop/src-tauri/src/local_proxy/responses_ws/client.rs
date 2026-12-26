//! Only creates enter the synchronous routing pipeline. A separate async reader
//! handles interrupts, pongs and peer closure even during a generation or backoff.
use super::*;
use futures_util::{stream::SplitSink, SinkExt, StreamExt};
use std::{cell::RefCell, rc::Rc};
use tokio::sync::{mpsc, oneshot, OwnedSemaphorePermit, Semaphore};
use tokio::time::timeout;
use tokio_tungstenite::WebSocketStream;
use tokio_util::sync::CancellationToken;
use tungstenite::{Error, Utf8Bytes};

#[cfg(test)]
mod tests;

const PROBE_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_QUEUED_FRAMES: usize = 64;
const INLINE_PARSE_BYTES: usize = 64 * 1024;
type Wire = WebSocketStream<tokio::net::TcpStream>;

pub(super) struct Incoming {
    pub(super) body: Result<Value, &'static str>,
    pub(super) bytes: usize,
    _permit: OwnedSemaphorePermit,
}

/// Each create gets a fresh token. Only the connection lifetime spans turns.
#[derive(Clone, Default)]
pub(super) struct Control {
    pub(super) closed: CancellationToken,
    pub(super) steer: CancellationToken,
    timing: Arc<Mutex<InterruptTiming>>,
}

#[derive(Default)]
struct InterruptTiming {
    visible: bool,
    requested: Option<Instant>,
    sent: Option<Instant>,
}

impl Control {
    /// A GUI acknowledgement may arrive before response.created. Wait for a
    /// genuine WebSocket ID so an HTTP fallback or an unsent create is unaffected.
    fn bind(&self) {
        if let Ok(mut timing) = self.timing.lock() {
            timing.visible = true;
            if timing.requested.is_some() {
                self.steer.cancel();
            }
        }
    }

    pub(super) fn interrupt(&self) {
        let Ok(mut timing) = self.timing.lock() else {
            return;
        };
        if timing.requested.is_some() {
            return;
        }
        timing.requested = Some(Instant::now());
        if timing.visible {
            self.steer.cancel();
        }
    }

    pub(super) fn forwarded(&self) {
        if let Ok(mut timing) = self.timing.lock() {
            timing.sent.get_or_insert_with(Instant::now);
        }
    }

    pub(super) fn was_forwarded(&self) -> bool {
        self.timing.lock().is_ok_and(|timing| timing.sent.is_some())
    }

    /// Measure from the first matching signal. Never log response IDs or input.
    pub(super) fn record(&self, outcome: &'static str) {
        let Some((start, sent)) = self
            .timing
            .lock()
            .ok()
            .and_then(|timing| timing.visible.then_some((timing.requested?, timing.sent)))
        else {
            return;
        };
        let millis = |end: Instant| end.duration_since(start).as_micros() as f64 / 1000.0;
        diagnostic_event(json!({
            "event":"responses_interrupt", "outcome":outcome,
            "forwardMs":sent.map(millis), "finishMs":millis(Instant::now())
        }));
    }

    pub(super) async fn stopped(&self) {
        tokio::select! {
            _ = self.closed.cancelled() => {}
            _ = self.steer.cancelled() => {}
        }
    }

    pub(super) fn cancelled(&self) -> bool {
        self.closed.is_cancelled() || self.steer.is_cancelled()
    }
}

#[derive(Default)]
struct Signals {
    active: Option<(String, Control)>,
    probe: Option<(Vec<u8>, oneshot::Sender<()>)>,
}

struct Peer {
    sink: RefCell<SplitSink<Wire, Message>>,
    frames: RefCell<Option<mpsc::Receiver<Incoming>>>,
    signals: Arc<Mutex<Signals>>,
    closed: CancellationToken,
}

impl Drop for Peer {
    fn drop(&mut self) {
        self.closed.cancel();
    }
}

#[derive(Clone)]
pub(super) struct Client {
    peer: Rc<Peer>,
    pub(super) control: Control,
}

impl Client {
    pub(super) fn new(request: Request, header: Header) -> relay::Result<Self> {
        let response = Response::empty(101).with_header(header);
        let (tcp, buffered, guard) = request.upgrade_tcp("websocket", response)?;
        tcp.set_nonblocking(true)?;
        tcp.set_nodelay(true)?;
        let (tx, rx) = mpsc::channel(MAX_QUEUED_FRAMES);
        let signals = Arc::new(Mutex::new(Signals::default()));
        let control = Control::default();
        let reader = Reader {
            signals: signals.clone(),
            frames: tx,
            budget: Arc::new(Semaphore::new(MAX_MESSAGE)),
        };
        let closed = control.closed.clone();
        let sink = tauri::async_runtime::block_on(async move {
            let tcp = tokio::net::TcpStream::from_std(tcp)?;
            let wire =
                Wire::from_partially_read(tcp, buffered, Role::Server, Some(socket_config())).await;
            let (sink, stream) = wire.split();
            tokio::spawn(async move {
                let _guard = guard;
                let _close = closed.clone().drop_guard();
                tokio::select! {
                    biased;
                    _ = closed.cancelled() => {}
                    _ = reader.run(stream) => {}
                }
            });
            Ok::<_, io::Error>(sink)
        })?;
        Ok(Self {
            peer: Rc::new(Peer {
                sink: RefCell::new(sink),
                frames: RefCell::new(Some(rx)),
                signals,
                closed: control.closed.clone(),
            }),
            control,
        })
    }

    fn signals(&self) -> relay::Result<MutexGuard<'_, Signals>> {
        self.peer
            .signals
            .lock()
            .map_err(|_| Error::ConnectionClosed)
    }

    pub(super) fn read(&mut self) -> relay::Result<Incoming> {
        self.signals()?.active = None;
        let frame = self
            .peer
            .frames
            .borrow_mut()
            .as_mut()
            .ok_or(Error::ConnectionClosed)?
            .blocking_recv()
            .ok_or(Error::ConnectionClosed)?;
        if self.control.closed.is_cancelled() {
            return Err(Error::ConnectionClosed);
        }
        self.control = Control {
            closed: self.peer.closed.clone(),
            ..Control::default()
        };
        Ok(frame)
    }

    /// Bind only a response the CLI can see. Continuations keep its original ID.
    pub(super) fn bind(&self, id: &str) -> relay::Result<()> {
        if !id.is_empty() {
            self.signals()?
                .active
                .get_or_insert_with(|| (id.to_owned(), self.control.clone()));
            self.control.bind();
        }
        Ok(())
    }

    pub(super) fn visible_id(&self) -> relay::Result<Option<String>> {
        Ok(self.signals()?.active.as_ref().map(|(id, _)| id.clone()))
    }

    pub(super) fn send(&self, event: &Value) -> relay::Result<()> {
        self.write(Message::Text(event.to_string().into()))
    }

    /// A close lets Codex retry the same turn with its own full history.
    /// Never forward a provider's free-form close reason to the client.
    pub(super) fn close_for_retry(&self, reason: upstream::DisconnectReason) -> relay::Result<()> {
        use tungstenite::protocol::{frame::coding::CloseCode, CloseFrame};
        let code = match reason {
            upstream::DisconnectReason::ServiceRestart => CloseCode::Restart,
            upstream::DisconnectReason::TryLater => CloseCode::Again,
            _ => CloseCode::Error,
        };
        self.write(Message::Close(Some(CloseFrame {
            code,
            reason: Utf8Bytes::default(),
        })))
    }

    fn write(&self, message: Message) -> relay::Result<()> {
        let mut sink = self.peer.sink.borrow_mut();
        tauri::async_runtime::block_on(async {
            tokio::select! {
                biased;
                _ = self.control.closed.cancelled() => Err(Error::ConnectionClosed),
                result = timeout(UPSTREAM_UPLOAD_IDLE_TIMEOUT, sink.send(message)) => {
                    result.map_err(|_| Error::ConnectionClosed)?
                }
            }
        })
    }

    pub(super) fn wait(&self, delay: Duration) -> relay::Result<()> {
        tauri::async_runtime::block_on(async {
            tokio::select! {
                _ = tokio::time::sleep(delay) => {}
                _ = self.control.stopped() => {}
            }
        });
        self.confirm()
    }

    pub(super) fn confirm(&self) -> relay::Result<()> {
        if self.control.cancelled() {
            return Err(Error::ConnectionClosed);
        }
        let nonce = uuid::Uuid::new_v4().as_bytes().to_vec();
        let (tx, rx) = oneshot::channel();
        self.signals()?.probe = Some((nonce.clone(), tx));
        let mut sink = self.peer.sink.borrow_mut();
        let result = tauri::async_runtime::block_on(async {
            let probe = async {
                sink.send(Message::Ping(nonce.into())).await?;
                rx.await.map_err(|_| Error::ConnectionClosed)
            };
            let result = tokio::select! {
                biased;
                // Steering cancels this probe only. The same CLI socket must
                // still receive the interruption and carry the next create.
                _ = self.control.stopped() => return Err(Error::ConnectionClosed),
                result = timeout(PROBE_TIMEOUT, probe) => result.unwrap_or(Err(Error::ConnectionClosed)),
            };
            if result.is_err() {
                self.peer.closed.cancel();
            }
            result
        });
        self.signals()?.probe = None;
        if self.peer.closed.is_cancelled() {
            // A post-upgrade probe runs inside dispatch. Release queued inputs
            // now, even if routing and accounting have yet to unwind.
            self.peer.frames.borrow_mut().take();
        }
        result
    }
}

struct Reader {
    signals: Arc<Mutex<Signals>>,
    frames: mpsc::Sender<Incoming>,
    budget: Arc<Semaphore>,
}

impl Reader {
    async fn run(&self, mut stream: futures_util::stream::SplitStream<Wire>) {
        while let Some(Ok(frame)) = stream.next().await {
            match frame {
                Message::Close(_) => {
                    // Tungstenite flushes its automatic close reply on the next poll.
                    // The peer may already have disconnected.
                    let _ = timeout(PROBE_TIMEOUT, stream.next()).await;
                    break;
                }
                Message::Text(text) => {
                    if self.text(text).await.is_none() {
                        break;
                    }
                }
                Message::Pong(data) => self.pong(&data),
                // Polling the next frame flushes tungstenite's automatic pong.
                _ => {}
            }
        }
    }

    fn pong(&self, data: &[u8]) {
        let Ok(mut signals) = self.signals.lock() else {
            return;
        };
        if signals
            .probe
            .as_ref()
            .is_some_and(|(nonce, _)| nonce == data)
        {
            if let Some((_, tx)) = signals.probe.take() {
                // A simultaneous interrupt may already have cancelled the probe.
                let _ = tx.send(());
            }
        }
    }

    async fn text(&self, text: Utf8Bytes) -> Option<()> {
        let bytes = text.len();
        let parse = move || serde_json::from_str::<Value>(&text).map_err(|_| "invalid_json");
        let body = if bytes > INLINE_PARSE_BYTES {
            tokio::task::spawn_blocking(parse).await.ok()?
        } else {
            parse()
        };
        if let Ok(event) = &body {
            match event["type"].as_str() {
                Some("response.processed") => return Some(()),
                Some("response.interrupt") => return self.interrupt(event),
                _ => {}
            }
        }
        let permit = self
            .budget
            .clone()
            .try_acquire_many_owned(bytes as u32)
            .ok()?;
        self.frames
            .try_send(Incoming {
                body,
                bytes,
                _permit: permit,
            })
            .ok()
    }

    fn interrupt(&self, event: &Value) -> Option<()> {
        let signals = self.signals.lock().ok()?;
        let Some((id, control)) = &signals.active else {
            return Some(());
        };
        if event["response_id"].as_str() == Some(id) && event["mode"] == "discard_partial_items" {
            control.interrupt();
        }
        Some(())
    }
}

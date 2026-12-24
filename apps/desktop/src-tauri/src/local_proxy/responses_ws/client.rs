//! Keep the CLI socket on the request worker. During recovery, require a fresh
//! pong before another submission, including after a potentially slow upgrade.
use super::*;
use std::{cell::RefCell, rc::Rc, sync::mpsc};
use tungstenite::{Error, Utf8Bytes};

const PROBE_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_QUEUED_FRAMES: usize = 64;

struct Peer {
    socket: ClientSocket,
    pending: VecDeque<Utf8Bytes>,
}

/// Shared only with this worker's synchronous transport scope during a retry.
/// No socket is borrowed while running the routing or accounting pipeline.
#[derive(Clone)]
pub(super) struct Client(Rc<RefCell<Option<Peer>>>);

impl Client {
    pub(super) fn new(socket: ClientSocket) -> Self {
        Self(Rc::new(RefCell::new(Some(Peer {
            socket,
            pending: VecDeque::new(),
        }))))
    }

    pub(super) fn send(&self, event: &Value) -> relay::Result<()> {
        let mut state = self.0.borrow_mut();
        let peer = state.as_mut().ok_or(Error::ConnectionClosed)?;
        peer.socket.send(Message::Text(event.to_string().into()))
    }

    pub(super) fn read(&self) -> relay::Result<Utf8Bytes> {
        let mut state = self.0.borrow_mut();
        let peer = state.as_mut().ok_or(Error::ConnectionClosed)?;
        if let Some(text) = peer.pending.pop_front() {
            return Ok(text);
        }
        loop {
            match peer.socket.read()? {
                Message::Text(text) => return Ok(text),
                Message::Close(_) => return Err(Error::ConnectionClosed),
                _ => peer.socket.flush()?,
            }
        }
    }

    pub(super) fn confirm(&self) -> relay::Result<()> {
        // tiny_http upgrades expose only blocking Read + Write. A silent client
        // must not hold a request lease, model input or route past the deadline.
        let mut peer = self.0.borrow_mut().take().ok_or(Error::ConnectionClosed)?;
        let (tx, rx) = mpsc::sync_channel(1);
        thread::Builder::new()
            .name("responses-pong".into())
            .spawn(move || {
                let result = peer.probe().map(|()| peer);
                // On timeout the receiver has gone away. Drop the disconnected peer.
                drop(tx.send(result));
            })?;
        let peer = rx
            .recv_timeout(PROBE_TIMEOUT)
            .map_err(|_| Error::ConnectionClosed)??;
        *self.0.borrow_mut() = Some(peer);
        Ok(())
    }
}

impl Peer {
    fn probe(&mut self) -> relay::Result<()> {
        let nonce = uuid::Uuid::new_v4().as_bytes().to_vec();
        self.socket.send(Message::Ping(nonce.clone().into()))?;
        let mut bytes: usize = self.pending.iter().map(|text| text.len()).sum();
        let deadline = Instant::now() + PROBE_TIMEOUT;
        while Instant::now() < deadline {
            match self.socket.read()? {
                Message::Pong(data) if data == nonce => return Ok(()),
                Message::Close(_) => break,
                Message::Text(text) => {
                    // Steers can arrive before the pong. Preserve creates in wire order
                    // and let the normal loop consume stale control frames afterwards.
                    bytes = bytes.saturating_add(text.len());
                    if bytes > MAX_MESSAGE || self.pending.len() >= MAX_QUEUED_FRAMES {
                        break;
                    }
                    self.pending.push_back(text);
                }
                _ => self.socket.flush()?,
            }
        }
        Err(Error::ConnectionClosed)
    }
}

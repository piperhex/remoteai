//! Bounded, single-reader media stream. The phone is always drained, including while the page is unmounted.
use crate::model::{Error, Reader, Result};
use crate::wire::{self, Event, Video};
use parking_lot::{Condvar, Mutex};
use std::collections::VecDeque;
use std::io::{BufReader, Read};
use std::net::TcpStream;
use std::process::ChildStdout;
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};
use uuid::Uuid;

const QUEUE_BYTES: usize = 3 * 1024 * 1024;
const MAX_PACKETS: usize = 36;
const BATCH_BYTES: usize = 256 * 1024;
const READ_TIMEOUT: Duration = Duration::from_millis(850);
const LEASE: Duration = Duration::from_secs(8);

#[derive(Default)]
pub(crate) struct Stream {
    state: Mutex<State>,
    ready: Condvar,
}

#[derive(Default)]
struct State {
    ended: bool,
    viewer: Option<Viewer>,
}

struct Viewer {
    binding: Uuid,
    remote_owner: Option<String>,
    last_read: Instant,
    sequence: u64,
    last_batch: Vec<u8>,
    queue: VecDeque<Vec<u8>>,
    pending_bytes: usize,
    cursor: usize,
    reset: bool,
    waiting_key: bool,
}

impl Viewer {
    fn new(binding: Uuid, remote_owner: Option<&str>) -> Self {
        Self {
            binding,
            remote_owner: remote_owner.map(str::to_owned),
            last_read: Instant::now(),
            sequence: 0,
            last_batch: Vec::new(),
            queue: VecDeque::new(),
            pending_bytes: 0,
            cursor: 0,
            reset: false,
            waiting_key: true,
        }
    }

    fn discard(&mut self) {
        self.queue.clear();
        self.cursor = 0;
        self.pending_bytes = 0;
        self.reset = true;
        self.waiting_key = true;
    }

    fn push(&mut self, packet: Vec<u8>) {
        let full =
            self.pending_bytes + packet.len() > QUEUE_BYTES || self.queue.len() >= MAX_PACKETS;
        if full && !self.queue.is_empty() {
            if packet[0] == wire::PCM {
                return;
            }
            self.discard();
        }
        match packet[0] {
            wire::KEY => self.waiting_key = false,
            wire::DELTA if self.waiting_key => return,
            _ => {}
        }
        self.pending_bytes += packet.len();
        self.queue.push_back(packet);
    }

    fn batch(&mut self) -> (Vec<u8>, bool) {
        let reset = std::mem::take(&mut self.reset);
        // This flag invalidates any incomplete packet from the previous batch after a queue overflow.
        let mut bytes = vec![u8::from(reset)];
        while let Some(front) = self.queue.front() {
            let count = (BATCH_BYTES - bytes.len()).min(front.len() - self.cursor);
            bytes.extend_from_slice(&front[self.cursor..self.cursor + count]);
            self.pending_bytes -= count;
            self.cursor += count;
            if self.cursor < front.len() {
                break;
            }
            self.cursor = 0;
            self.queue.pop_front();
        }
        self.sequence += 1;
        self.last_batch.clone_from(&bytes);
        (bytes, reset && self.waiting_key)
    }
}

impl Stream {
    pub(crate) fn bind(&self, binding: Option<Uuid>, remote_owner: Option<&str>) {
        self.state.lock().viewer = binding.map(|id| Viewer::new(id, remote_owner));
        self.ready.notify_all();
    }

    pub(crate) fn bound(&self, binding: Uuid, remote_owner: Option<&str>) -> bool {
        let state = self.state.lock();
        !state.ended
            && state.viewer.as_ref().is_some_and(|viewer| {
                viewer.binding == binding
                    && viewer.remote_owner.as_deref() == remote_owner
                    && viewer.last_read.elapsed() <= LEASE
            })
    }

    pub(crate) fn expired(&self) -> Option<Uuid> {
        self.state
            .lock()
            .viewer
            .as_ref()
            .filter(|viewer| viewer.last_read.elapsed() > LEASE)
            .map(|viewer| viewer.binding)
    }

    pub(crate) fn ended(&self) -> bool {
        self.state.lock().ended
    }

    pub(crate) fn end(&self) {
        let mut state = self.state.lock();
        state.ended = true;
        state.viewer = None;
        self.ready.notify_all();
    }

    pub(crate) fn read(&self, reader: Reader) -> Result<(Vec<u8>, bool)> {
        let deadline = Instant::now() + READ_TIMEOUT;
        let mut state = self.state.lock();
        loop {
            if state.ended {
                return Err(Error::Disconnected);
            }
            let viewer = state
                .viewer
                .as_mut()
                .filter(|v| v.binding == reader.binding)
                .ok_or(Error::Replaced)?;
            viewer.last_read = Instant::now();
            if reader.sequence == viewer.sequence && reader.sequence != 0 {
                return Ok((viewer.last_batch.clone(), false));
            }
            if viewer.sequence.checked_add(1) != Some(reader.sequence) {
                return Err(Error::Invalid);
            }
            if !viewer.queue.is_empty() || viewer.reset || Instant::now() >= deadline {
                return Ok(viewer.batch());
            }
            self.ready.wait_until(&mut state, deadline);
        }
    }

    pub(crate) fn video(self: &Arc<Self>, socket: TcpStream) {
        let stream = self.clone();
        thread::spawn(move || {
            let mut input = BufReader::with_capacity(128 * 1024, socket);
            let mut video = Video::default();
            while let Ok(event) = video.next(&mut input) {
                let mut state = stream.state.lock();
                let Some(viewer) = state.viewer.as_mut() else {
                    continue; // No background packet copies, decoder, IPC or canvas.
                };
                match event {
                    Event::Size | Event::Config => viewer.waiting_key = true,
                    Event::Frame { key, pts } if key || !viewer.waiting_key => {
                        viewer.push(video.packet(key, pts));
                        stream.ready.notify_one();
                    }
                    _ => {}
                }
            }
            stream.end();
        });
    }

    pub(crate) fn audio(self: &Arc<Self>, binding: Uuid, mut pipe: ChildStdout) {
        let stream = self.clone();
        thread::spawn(move || {
            let mut magic = [0; 4];
            if pipe.read_exact(&mut magic).is_ok() && magic == *b"PCM\x01" {
                let mut block = [0u8; 3840];
                while pipe.read_exact(&mut block).is_ok() {
                    if block.iter().any(|&sample| sample != 0) && !stream.pcm(binding, &block) {
                        return;
                    }
                }
            }
            stream.pcm(binding, &[]);
        });
    }

    pub(crate) fn pcm(&self, binding: Uuid, block: &[u8]) -> bool {
        let mut state = self.state.lock();
        let Some(viewer) = state.viewer.as_mut().filter(|v| v.binding == binding) else {
            return false;
        };
        let kind = if block.is_empty() {
            wire::NO_AUDIO
        } else {
            wire::PCM
        };
        let mut packet = wire::header(kind, 0, block.len());
        packet.extend_from_slice(block);
        viewer.push(packet);
        self.ready.notify_one();
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn overflow_flushes_incomplete_payload_and_requires_a_new_key() {
        let mut viewer = Viewer::new(Uuid::new_v4(), None);
        viewer.push(vec![wire::KEY; BATCH_BYTES + 100]);
        let (first, reset) = viewer.batch();
        assert_eq!(first.len(), BATCH_BYTES);
        assert!(!reset);
        for _ in 0..MAX_PACKETS {
            viewer.push(vec![wire::DELTA, 5]);
        }
        let (next, request_key) = viewer.batch();
        assert_eq!(next, [1]);
        assert!(request_key);
        viewer.push(vec![wire::DELTA, 6]);
        viewer.push(vec![wire::KEY, 7]);
        viewer.push(vec![wire::DELTA, 8]);
        assert_eq!(
            viewer.batch(),
            (vec![0, wire::KEY, 7, wire::DELTA, 8], false)
        );
        assert_eq!(viewer.pending_bytes, 0);
    }

    #[test]
    fn incoming_key_replaces_full_queue_and_late_pcm_never_discards_video() {
        let mut viewer = Viewer::new(Uuid::new_v4(), None);
        viewer.push(vec![wire::KEY; QUEUE_BYTES]);
        viewer.push(vec![wire::PCM, 3]);
        assert_eq!(viewer.pending_bytes, QUEUE_BYTES);
        assert!(!viewer.reset);
        viewer.push(vec![wire::KEY, 4]);
        assert_eq!(viewer.batch(), (vec![1, wire::KEY, 4], false));
    }

    #[test]
    fn only_the_attached_link_can_control_a_live_remote_viewer() {
        let stream = Stream::default();
        let remote = Uuid::new_v4();
        let local = Uuid::new_v4();
        stream.bind(Some(remote), Some("viewer"));
        assert!(stream.bound(remote, Some("viewer")));
        assert!(!stream.bound(remote, Some("other")));
        assert!(!stream.bound(remote, None));
        stream.state.lock().viewer.as_mut().unwrap().last_read -= LEASE;
        assert!(!stream.bound(remote, Some("viewer")));
        stream.bind(Some(local), None);
        assert!(!stream.bound(remote, Some("viewer")));
        assert!(!stream.bound(local, Some("viewer")));
        assert!(stream.bound(local, None));
        stream.end();
        assert!(!stream.bound(local, None));
    }

    #[test]
    fn expired_viewer_and_out_of_order_reader_do_not_consume_the_stream() {
        let stream = Stream::default();
        let binding = Uuid::new_v4();
        stream.bind(Some(binding), None);
        let reader = Reader {
            id: Uuid::new_v4(),
            binding,
            sequence: 2,
        };
        assert_eq!(stream.read(reader), Err(Error::Invalid));
        stream.state.lock().viewer.as_mut().unwrap().last_read -= LEASE;
        assert_eq!(stream.expired(), Some(binding));
        stream.bind(None, None);
        assert_eq!(stream.expired(), None);
        assert_eq!(stream.read(reader), Err(Error::Replaced));
        assert!(!stream.ended());
    }
}

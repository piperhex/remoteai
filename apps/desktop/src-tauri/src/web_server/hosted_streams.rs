//! Authenticated, leased channels. Only explicitly registered host operations can create resources.
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::{HashMap, VecDeque},
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc, Condvar, Mutex, Weak,
    },
    time::{Duration, Instant},
};
use tauri::ipc::{Channel, InvokeResponseBody};

#[path = "hosted_streams_batch.rs"]
mod batch;
#[path = "hosted_streams_http.rs"]
mod http;
#[path = "hosted_streams_registry.rs"]
mod registry;
#[cfg(test)]
#[path = "hosted_streams_tests.rs"]
mod tests;
pub(super) use batch::{push_batch, pushed, Reader, Reply};
pub(super) use http::{handle, PATH};
pub(super) use registry::shutdown;

const MAX_FRAME_BYTES: usize = 2 * 1024 * 1024;
const MAX_BUFFER_BYTES: usize = 8 * 1024 * 1024;
const MAX_EVENTS: usize = 512;
const MAX_POLL_EVENTS: usize = 64;
const MAX_OPERATIONS: usize = 16;
const MAX_RESOURCES: usize = 8;
const MAX_CHILDREN: usize = 16;
const POLL_WAIT: Duration = Duration::from_secs(20);
const IDLE_LEASE: Duration = Duration::from_secs(90);
const CLOSED: &str = "client.hostedStream.closed";
type Cleanup = Box<dyn FnOnce() + Send>;

#[derive(Clone, Serialize)]
pub(crate) struct Frame {
    sequence: u64,
    channel: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    payload: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    binary: Option<String>,
    #[serde(skip)]
    bytes: usize,
}

#[derive(Serialize)]
pub(crate) struct Poll {
    events: Vec<Frame>,
    closed: bool,
    reason: Option<String>,
    retry: bool,
}

struct Buffer {
    events: VecDeque<Frame>,
    bytes: usize,
    sequence: u64,
    acknowledged: u64,
    delivered: u64,
    touched: Instant,
    reason: Option<String>,
    resources: HashMap<String, String>,
    cleanup: Option<Cleanup>,
    children: Vec<Weak<HostedStream>>,
}

pub(crate) struct HostedStream {
    buffer: Mutex<Buffer>,
    ready: Condvar,
    polling: AtomicBool,
    operations: AtomicUsize,
}

impl HostedStream {
    fn new() -> Self {
        Self {
            buffer: Mutex::new(Buffer {
                events: VecDeque::new(),
                bytes: 0,
                sequence: 0,
                acknowledged: 0,
                delivered: 0,
                touched: Instant::now(),
                reason: None,
                resources: HashMap::new(),
                cleanup: None,
                children: Vec::new(),
            }),
            ready: Condvar::new(),
            polling: AtomicBool::new(false),
            operations: AtomicUsize::new(0),
        }
    }

    pub(crate) fn channel<T>(self: &Arc<Self>, name: &str) -> Channel<T> {
        // The registry owns the stream; native callbacks must not keep abandoned streams alive.
        let weak = Arc::downgrade(self);
        let name = name.to_owned();
        Channel::new(move |body| {
            let stream = weak.upgrade().ok_or_else(disconnected)?;
            stream.push(&name, body).map_err(|_| disconnected())
        })
    }

    pub(crate) fn set_resource(&self, kind: &str, id: String) -> Result<(), String> {
        let mut buffer = self.buffer.lock().map_err(|_| CLOSED.to_owned())?;
        if buffer.reason.is_some()
            || buffer.resources.contains_key(kind)
            || buffer.resources.len() >= MAX_RESOURCES
        {
            return Err(CLOSED.to_owned());
        }
        buffer.resources.insert(kind.to_owned(), id);
        Ok(())
    }

    pub(crate) fn resource_id(&self, kind: &str) -> Result<String, String> {
        let buffer = self.buffer.lock().map_err(|_| CLOSED.to_owned())?;
        if buffer.reason.is_some() {
            return Err(CLOSED.to_owned());
        }
        buffer
            .resources
            .get(kind)
            .cloned()
            .ok_or_else(|| CLOSED.to_owned())
    }

    pub(crate) fn set_cleanup(&self, cleanup: Cleanup) {
        let mut cleanup = Some(cleanup);
        if let Ok(mut buffer) = self.buffer.lock() {
            if buffer.reason.is_none() && buffer.cleanup.is_none() {
                buffer.cleanup = cleanup.take();
            }
        }
        // A resource may finish opening after its lease was cancelled. Never leak it in that race.
        if let Some(cleanup) = cleanup {
            run_cleanup(cleanup);
        }
    }

    /// A single producer can wait for browser acknowledgements before publishing its next frame.
    /// This does not reserve capacity; push still enforces the limits if another producer races it.
    pub(crate) fn wait_for_capacity(&self, bytes: usize, timeout: Duration) -> Result<(), String> {
        if bytes > MAX_FRAME_BYTES {
            return Err(CLOSED.to_owned());
        }
        let buffer = self.buffer.lock().map_err(|_| CLOSED.to_owned())?;
        let (buffer, _) = self
            .ready
            .wait_timeout_while(buffer, timeout, |value| {
                value.reason.is_none()
                    && (value.bytes + bytes > MAX_BUFFER_BYTES || value.events.len() >= MAX_EVENTS)
            })
            .map_err(|_| CLOSED.to_owned())?;
        if buffer.reason.is_some()
            || buffer.bytes + bytes > MAX_BUFFER_BYTES
            || buffer.events.len() >= MAX_EVENTS
        {
            return Err(CLOSED.to_owned());
        }
        Ok(())
    }

    pub(crate) fn close(&self, reason: &str) {
        let (cleanup, children) = match self.buffer.lock() {
            Ok(mut buffer) => {
                buffer.reason.get_or_insert_with(|| reason.to_owned());
                (buffer.cleanup.take(), std::mem::take(&mut buffer.children))
            }
            Err(_) => (None, Vec::new()),
        };
        for child in children.into_iter().filter_map(|child| child.upgrade()) {
            child.close(reason);
        }
        self.ready.notify_all();
        batch::notify();
        if let Some(cleanup) = cleanup {
            run_cleanup(cleanup);
        }
    }

    fn push(&self, channel: &str, body: InvokeResponseBody) -> Result<(), String> {
        let frame = decode_frame(channel, body).inspect_err(|_| self.close(CLOSED))?;
        let mut buffer = self.buffer.lock().map_err(|_| CLOSED.to_owned())?;
        if buffer.reason.is_some() {
            return Err(CLOSED.to_owned());
        }
        if frame.bytes > MAX_FRAME_BYTES
            || buffer.bytes + frame.bytes > MAX_BUFFER_BYTES
            || buffer.events.len() >= MAX_EVENTS
        {
            drop(buffer);
            self.close(CLOSED);
            return Err(CLOSED.to_owned());
        }
        buffer.sequence += 1;
        let sequence = buffer.sequence;
        buffer.bytes += frame.bytes;
        buffer.events.push_back(Frame { sequence, ..frame });
        drop(buffer);
        self.ready.notify_all();
        batch::notify();
        Ok(())
    }

    fn poll(&self, cursor: u64, wait: Duration) -> Result<Poll, String> {
        self.poll_bounded(cursor, wait, MAX_FRAME_BYTES)
    }

    fn poll_bounded(&self, cursor: u64, wait: Duration, bytes: usize) -> Result<Poll, String> {
        if self.polling.swap(true, Ordering::AcqRel) {
            // A disconnected HTTP response can leave its old long poll running until its deadline.
            // Ask the replacement reader to back off; never queue another waiter or end its shell.
            return Ok(Poll {
                events: Vec::new(),
                closed: false,
                reason: None,
                retry: true,
            });
        }
        let _guard = PollGuard(&self.polling);
        let mut buffer = self.buffer.lock().map_err(|_| CLOSED.to_owned())?;
        if cursor < buffer.acknowledged || cursor > buffer.delivered {
            return Err(CLOSED.to_owned());
        }
        acknowledge(&mut buffer, cursor);
        self.ready.notify_all();
        buffer.touched = Instant::now();
        let (mut buffer, _) = self
            .ready
            .wait_timeout_while(buffer, wait, |value| {
                value.events.is_empty() && value.reason.is_none()
            })
            .map_err(|_| CLOSED.to_owned())?;
        let events = collect_frames(&buffer, bytes);
        if let Some(last) = events.last() {
            buffer.delivered = buffer.delivered.max(last.sequence);
        }
        // Drain all queued output before reporting terminal closure.
        let closed = buffer.reason.is_some() && events.len() == buffer.events.len();
        Ok(Poll {
            events,
            closed,
            reason: buffer.reason.clone(),
            retry: false,
        })
    }

    fn expired(&self) -> bool {
        self.buffer
            .lock()
            .map(|value| value.touched.elapsed() >= IDLE_LEASE)
            .unwrap_or(true)
    }

    fn operation(&self) -> Result<OperationGuard<'_>, String> {
        let previous = self.operations.fetch_add(1, Ordering::AcqRel);
        let guard = OperationGuard(&self.operations);
        if previous >= MAX_OPERATIONS {
            return Err(CLOSED.to_owned());
        }
        let mut buffer = self.buffer.lock().map_err(|_| CLOSED.to_owned())?;
        if buffer.reason.is_some() {
            return Err(CLOSED.to_owned());
        }
        buffer.touched = Instant::now();
        Ok(guard)
    }
}

/// Child paths require the authenticated relay stream's capability, never a supplied session ID alone.
pub(super) fn attach_remote_child(
    args: &Value,
    child: &Arc<HostedStream>,
) -> Result<String, String> {
    attach_child(args, child, "remote")
}

pub(super) fn attach_ssh_monitor(
    args: &Value,
    child: &Arc<HostedStream>,
) -> Result<String, String> {
    attach_child(args, child, "ssh")
}

fn attach_child(args: &Value, child: &Arc<HostedStream>, resource: &str) -> Result<String, String> {
    let parent = &args["parent"];
    let parent = registry::owned(
        parent["id"].as_str().ok_or(CLOSED)?,
        parent["token"].as_str().ok_or(CLOSED)?,
    )?;
    if Arc::ptr_eq(&parent, child) {
        return Err(CLOSED.into());
    }
    let owner = parent.resource_id(resource)?;
    let mut buffer = parent.buffer.lock().map_err(|_| CLOSED)?;
    buffer.children.retain(|child| {
        child.upgrade().is_some_and(|child| {
            child
                .buffer
                .lock()
                .is_ok_and(|buffer| buffer.reason.is_none())
        })
    });
    if buffer.reason.is_some() || buffer.children.len() >= MAX_CHILDREN {
        return Err(CLOSED.into());
    }
    buffer.children.push(Arc::downgrade(child));
    Ok(owner)
}

fn decode_frame(channel: &str, body: InvokeResponseBody) -> Result<Frame, String> {
    let (payload, binary, bytes) = match body {
        InvokeResponseBody::Json(value) => {
            if value.len() > MAX_FRAME_BYTES {
                return Err(CLOSED.to_owned());
            }
            let payload = serde_json::from_str(&value).map_err(|_| CLOSED.to_owned())?;
            (Some(payload), None, value.len())
        }
        InvokeResponseBody::Raw(value) => {
            if value.len() > MAX_FRAME_BYTES * 3 / 4 {
                return Err(CLOSED.to_owned());
            }
            let data = STANDARD.encode(value);
            let bytes = data.len();
            (None, Some(data), bytes)
        }
    };
    Ok(Frame {
        sequence: 0,
        channel: channel.to_owned(),
        payload,
        binary,
        bytes,
    })
}

fn acknowledge(buffer: &mut Buffer, cursor: u64) {
    while buffer
        .events
        .front()
        .is_some_and(|event| event.sequence <= cursor)
    {
        if let Some(event) = buffer.events.pop_front() {
            buffer.bytes -= event.bytes;
        }
    }
    buffer.acknowledged = cursor;
}

fn collect_frames(buffer: &Buffer, limit: usize) -> Vec<Frame> {
    let mut bytes = 0;
    buffer
        .events
        .iter()
        .take(MAX_POLL_EVENTS)
        .take_while(|frame| {
            bytes += frame.bytes;
            bytes <= limit
        })
        .cloned()
        .collect()
}

fn run_cleanup(cleanup: Cleanup) {
    // SSH cleanup may wait on I/O; PTY cleanup must never run inside its own output callback.
    tauri::async_runtime::spawn_blocking(cleanup);
}

fn disconnected() -> tauri::Error {
    std::io::Error::new(std::io::ErrorKind::BrokenPipe, CLOSED).into()
}

struct PollGuard<'a>(&'a AtomicBool);
impl Drop for PollGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}
struct OperationGuard<'a>(&'a AtomicUsize);
impl Drop for OperationGuard<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

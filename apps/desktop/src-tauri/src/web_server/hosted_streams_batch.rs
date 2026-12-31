//! Multiplex idle channels so HTTP/1 browsers retain connections for commands and acknowledgements.
use super::{registry, HostedStream, Poll, CLOSED, MAX_FRAME_BYTES};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    sync::{Arc, Condvar, Mutex},
    time::{Duration, Instant},
};

const MAX_STREAMS: usize = 64;
// New channels can join the next browser batch within this deadline without cancelling live reads.
const WAIT: Duration = Duration::from_secs(1);
static WAKE: (Mutex<u64>, Condvar) = (Mutex::new(0), Condvar::new());
static PUSH: std::sync::OnceLock<tokio::sync::watch::Sender<()>> = std::sync::OnceLock::new();

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::web_server) struct Reader {
    id: String,
    token: String,
    cursor: u64,
}

#[derive(Serialize)]
pub(in crate::web_server) struct Reply {
    id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    poll: Option<Poll>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

pub(super) fn notify() {
    if let Some(push) = PUSH.get() {
        push.send_replace(());
    }
    if let Ok(mut generation) = WAKE.0.lock() {
        *generation = generation.wrapping_add(1);
        WAKE.1.notify_all();
    }
}

pub(in crate::web_server) fn pushed() -> tokio::sync::watch::Receiver<()> {
    PUSH.get_or_init(|| tokio::sync::watch::channel(()).0)
        .subscribe()
}

/// Share ownership checks, bounded replay, acknowledgements and lease renewal with legacy HTTP.
pub(in crate::web_server) fn push_batch(readers: &[Reader]) -> Result<Option<Vec<Reply>>, String> {
    validate(readers)?;
    let streams: Vec<_> = readers
        .iter()
        .map(|reader| registry::owned(&reader.id, &reader.token))
        .collect();
    let replies = collect(readers, &streams);
    Ok(replies.iter().any(ready).then_some(replies))
}

pub(super) fn poll(readers: Vec<Reader>) -> Result<Vec<Reply>, String> {
    validate(&readers)?;
    // Authenticate every member independently. A missing/expired member must not close its neighbours.
    let streams: Vec<_> = readers
        .iter()
        .map(|reader| registry::owned(&reader.id, &reader.token))
        .collect();
    let deadline = Instant::now() + WAIT;
    loop {
        let observed = *WAKE.0.lock().map_err(|_| CLOSED.to_owned())?;
        let replies = collect(&readers, &streams);
        if replies.iter().any(ready) || Instant::now() >= deadline {
            return Ok(replies);
        }
        let generation = WAKE.0.lock().map_err(|_| CLOSED.to_owned())?;
        let _waiting = WAKE
            .1
            .wait_timeout_while(
                generation,
                deadline.saturating_duration_since(Instant::now()),
                |value| *value == observed,
            )
            .map_err(|_| CLOSED.to_owned())?;
    }
}

fn validate(readers: &[Reader]) -> Result<(), String> {
    let mut ids = HashSet::new();
    if readers.is_empty()
        || readers.len() > MAX_STREAMS
        || readers.iter().any(|reader| !ids.insert(&reader.id))
    {
        return Err(CLOSED.to_owned());
    }
    Ok(())
}

fn collect(readers: &[Reader], streams: &[Result<Arc<HostedStream>, String>]) -> Vec<Reply> {
    let mut remaining = MAX_FRAME_BYTES;
    readers
        .iter()
        .zip(streams)
        .map(|(reader, stream)| {
            let result = stream
                .as_ref()
                .map_err(Clone::clone)
                .and_then(|stream| stream.poll_bounded(reader.cursor, Duration::ZERO, remaining));
            let (poll, error) = match result {
                Ok(poll) => {
                    remaining -= poll.events.iter().map(|frame| frame.bytes).sum::<usize>();
                    (Some(poll), None)
                }
                Err(error) => (None, Some(error)),
            };
            Reply {
                id: reader.id.clone(),
                poll,
                error,
            }
        })
        .collect()
}

fn ready(reply: &Reply) -> bool {
    reply.error.is_some()
        || reply
            .poll
            .as_ref()
            .is_some_and(|poll| !poll.events.is_empty() || poll.closed || poll.retry)
}

#[cfg(test)]
#[path = "hosted_streams_batch_tests.rs"]
mod tests;

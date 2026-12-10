use super::super::types::{TerminalEvent, TerminalSize};
use serde::Serialize;
use std::{collections::VecDeque, sync::Mutex};

const MAX_BYTES: usize = 512 * 1024;
const READ_BYTES: usize = 32 * 1024;
const MAX_EVENTS: usize = 2048;

#[derive(Default)]
pub(super) struct Output(Mutex<History>);

#[derive(Default)]
struct History {
    events: VecDeque<(u64, TerminalEvent)>,
    discarded_grid: Option<TerminalSize>,
    sequence: u64,
    delivered: u64,
    legacy: u64,
    bytes: usize,
    exited: bool,
}

#[derive(Serialize)]
pub(super) struct Read {
    found: bool,
    events: Vec<TerminalEvent>,
    cursor: u64,
    truncated: bool,
}

fn size(event: &TerminalEvent) -> usize {
    match event {
        TerminalEvent::Output { data } => data.len(),
        _ => 0,
    }
}

impl Output {
    pub(super) fn push(&self, event: TerminalEvent) -> bool {
        let Ok(mut history) = self.0.lock() else {
            return false;
        };
        history.exited |= matches!(event, TerminalEvent::Exit { .. });
        if let TerminalEvent::Output { data } = event {
            for chunk in data.chunks(READ_BYTES) {
                history.append(TerminalEvent::Output {
                    data: chunk.to_vec(),
                });
            }
        } else {
            history.append(event);
        }
        true
    }

    pub(super) fn exited(&self) -> bool {
        self.0.lock().map_or(true, |history| history.exited)
    }

    /// Fence the lease at a published sequence so subsequent bytes cannot coalesce into it.
    pub(super) fn start_lease(&self) -> super::Result<u64> {
        let mut history = self.0.lock().map_err(|_| super::Error::Closed)?;
        history.delivered = history.sequence;
        Ok(history.sequence)
    }

    pub(super) fn credit(&self, from: u64, requested: u64) -> super::Result<(u64, usize)> {
        let history = self.0.lock().map_err(|_| super::Error::Closed)?;
        let next = requested.min(history.delivered).max(from);
        let bytes = history
            .events
            .iter()
            .filter(|(seq, _)| *seq > from && *seq <= next)
            .map(|(_, event)| size(event))
            .sum();
        Ok((next, bytes))
    }

    pub(super) fn read(&self, cursor: Option<u64>) -> Result<serde_json::Value, super::Error> {
        let mut history = self.0.lock().map_err(|_| super::Error::Closed)?;
        let requested = cursor.unwrap_or(history.legacy);
        let start = history
            .events
            .front()
            .map_or(history.sequence, |(seq, _)| seq - 1);
        let mut next = requested.max(start);
        let mut bytes = 0;
        let mut events = Vec::new();
        if requested < start {
            if let Some(size) = history.discarded_grid {
                events.push(TerminalEvent::Grid { size });
            }
        }
        for (seq, event) in history.events.iter().filter(|(seq, _)| *seq > requested) {
            next = *seq;
            bytes += size(event);
            events.push(event.clone());
            if bytes >= READ_BYTES {
                break;
            }
        }
        history.delivered = history.delivered.max(next.min(history.sequence));
        if cursor.is_none() {
            history.legacy = next;
            drop(history);
            return super::serialize(events);
        }
        drop(history);
        super::serialize(Read {
            found: true,
            events,
            cursor: next,
            truncated: requested < start,
        })
    }
}

impl History {
    fn append(&mut self, event: TerminalEvent) {
        self.bytes += size(&event);
        if let TerminalEvent::Output { data } = &event {
            if let Some((seq, TerminalEvent::Output { data: previous })) = self.events.back_mut() {
                if *seq > self.delivered && previous.len() + data.len() <= READ_BYTES {
                    previous.extend_from_slice(data);
                    self.trim();
                    return;
                }
            }
        }
        self.sequence += 1;
        self.events.push_back((self.sequence, event));
        self.trim();
    }

    fn trim(&mut self) {
        while self.bytes > MAX_BYTES || self.events.len() > MAX_EVENTS {
            if let Some((_, event)) = self.events.pop_front() {
                self.bytes -= size(&event);
                if let TerminalEvent::Grid { size } = event {
                    self.discarded_grid = Some(size);
                }
            }
        }
    }
}

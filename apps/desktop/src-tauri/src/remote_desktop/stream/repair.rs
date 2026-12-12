//! WebRTC's responder can retry a whole 8192-packet cache every 100 ms. Limit retries to useful
//! packets and share one byte budget across simultaneous NACK tasks on this video SSRC.
use std::time::{Duration, Instant};

const HISTORY_SIZE: usize = 4096;
const RETRY_LIFETIME: Duration = Duration::from_millis(550);
const RETRY_SPACING: Duration = Duration::from_millis(80);
const MAX_RETRIES: u8 = 3;
const BURST_BYTES: usize = 10 * super::MTU;
const REPAIR_FRACTION: f64 = 0.20;

#[derive(Debug, PartialEq)]
pub(super) enum Action {
    Original,
    Retry,
    Suppress,
}

struct Entry {
    sequence: u16,
    sent: Instant,
    bytes: u64,
    requested: bool,
    last_retry: Option<Instant>,
    retries: u8,
}

pub(super) struct History {
    last: Option<u16>,
    started: Option<Instant>,
    packets: Vec<Option<Entry>>,
    bytes: u64,
    new_requests: u64,
    tokens: f64,
    updated: Instant,
}

impl Default for History {
    fn default() -> Self {
        Self {
            last: None,
            started: None,
            packets: (0..HISTORY_SIZE).map(|_| None).collect(),
            bytes: 0,
            new_requests: 0,
            tokens: BURST_BYTES as f64,
            updated: Instant::now(),
        }
    }
}

impl History {
    pub fn take_new_requests(&mut self) -> u64 {
        std::mem::take(&mut self.new_requests)
    }

    pub fn progress(&self, sequence: u16) -> Option<super::Receipt> {
        let entry = self.packets[usize::from(sequence) % HISTORY_SIZE].as_ref()?;
        (entry.sequence == sequence).then_some(super::Receipt {
            started: self.started?,
            sent: entry.sent,
            bytes: entry.bytes,
            pending: self.bytes - entry.bytes,
        })
    }

    pub fn classify(&mut self, sequence: u16, now: Instant, bitrate: u32, bytes: usize) -> Action {
        // A single TrackLocalStaticSample serializes originals; only the NACK responder can
        // present an older sequence. Compare modulo 2^16 so the wrap is a normal forward step.
        let entry = &mut self.packets[usize::from(sequence) % HISTORY_SIZE];
        if self
            .last
            .is_none_or(|last| (sequence.wrapping_sub(last) as i16) > 0)
        {
            self.last = Some(sequence);
            self.started.get_or_insert(now);
            self.bytes += bytes as u64;
            *entry = Some(Entry {
                sequence,
                sent: now,
                bytes: self.bytes,
                requested: false,
                last_retry: None,
                retries: 0,
            });
            return Action::Original;
        }
        let Some(packet) = entry.as_mut().filter(|packet| packet.sequence == sequence) else {
            return Action::Suppress;
        };
        if !packet.requested {
            packet.requested = true;
            self.new_requests += 1;
        }
        if !packet.can_retry(now) {
            return Action::Suppress;
        }
        let elapsed = now.saturating_duration_since(self.updated).as_secs_f64();
        self.tokens = (self.tokens + elapsed * f64::from(bitrate) * REPAIR_FRACTION / 8.0)
            .min(BURST_BYTES as f64);
        self.updated = now;
        if self.tokens < bytes as f64 {
            return Action::Suppress;
        }
        self.tokens -= bytes as f64;
        packet.last_retry = Some(now);
        packet.retries += 1;
        Action::Retry
    }
}

impl Entry {
    fn can_retry(&self, now: Instant) -> bool {
        self.retries < MAX_RETRIES
            && now.saturating_duration_since(self.sent) <= RETRY_LIFETIME
            && self
                .last_retry
                .is_none_or(|retry| now.saturating_duration_since(retry) >= RETRY_SPACING)
    }
}

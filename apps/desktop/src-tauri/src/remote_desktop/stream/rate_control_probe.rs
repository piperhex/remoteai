//! Before the first video receiver report, a fast encoder can fill a slow
//! wireless queue for several seconds. Bound this first active interval only.
use super::{Feedback, Profile};
use std::time::Instant;

const INITIAL_BITRATE: u32 = 1_800_000;
const BUSY_BITRATE: u64 = 2_400_000;
const MIN_BYTES: usize = 20 * 1024;
const MIN_FRAMES: u32 = 3;
const MAX_UNCONFIRMED_WINDOWS: u8 = 8;
const IDLE_WINDOWS: u8 = 3;

#[derive(Default)]
enum Phase {
    #[default]
    Waiting,
    Probing,
    Done,
}

#[derive(Default)]
pub(super) struct Probe {
    phase: Phase,
    first: Option<Instant>,
    frames: u32,
    bytes: usize,
    windows: u8,
    idle: u8,
    unconfirmed: u8,
}

impl Probe {
    pub fn frame(&mut self, current: Profile, bytes: usize) -> Option<Profile> {
        if !matches!(self.phase, Phase::Waiting) || u64::from(current.bitrate) < BUSY_BITRATE {
            return None;
        }
        // Ignore the initial IDR when estimating sustained demand. A single large
        // still image must retain the requested encoder quality.
        self.frames += 1;
        let now = Instant::now();
        let Some(first) = self.first else {
            self.first = Some(now);
            return None;
        };
        self.bytes += bytes;
        let nominal = f64::from(self.frames - 1) / f64::from(current.fps);
        let elapsed = nominal.max(now.duration_since(first).as_secs_f64());
        let demand = self.bytes as f64 * 8.0 / elapsed;
        if self.frames < MIN_FRAMES || self.bytes < MIN_BYTES || demand < BUSY_BITRATE as f64 {
            return None;
        }
        self.phase = Phase::Probing;
        Some(Profile {
            bitrate: INITIAL_BITRATE,
            ..current
        })
    }

    pub fn sample(&mut self, active: bool, received: bool) {
        self.first = None;
        self.frames = 0;
        self.bytes = 0;
        if self.running() {
            self.unconfirmed = if received {
                0
            } else {
                self.unconfirmed.saturating_add(1)
            };
            self.windows = self.windows.saturating_add(1);
            self.idle = if active {
                0
            } else {
                self.idle.saturating_add(1)
            };
        }
    }

    pub fn running(&self) -> bool {
        matches!(self.phase, Phase::Probing)
    }

    pub fn finish(&mut self) {
        self.phase = Phase::Done;
    }

    pub fn next(
        &mut self,
        current: Profile,
        requested: Profile,
        feedback: Feedback,
    ) -> Option<Profile> {
        if self.idle >= IDLE_WINDOWS {
            *self = Self::default();
            return Some(requested);
        }
        if self.unconfirmed >= MAX_UNCONFIRMED_WINDOWS {
            // Older peers without RR support must not be capped indefinitely.
            self.finish();
            return Some(requested);
        }
        let loss = feedback.loss?;
        if self.windows < 2 || loss.value >= 0.01 {
            return None;
        }
        let quick = feedback.timely();
        let mut bitrate = if quick {
            current.bitrate * 7 / 5
        } else {
            current.bitrate * 11 / 10
        };
        if let Some(capacity) = super::recent(feedback.capacity) {
            // A receiver cannot measure unused bandwidth. Test a smaller increment
            // only while new reports confirm low delay and no meaningful loss.
            let floor = if quick { current.bitrate * 6 / 5 } else { 0 };
            bitrate = bitrate.min(capacity.saturating_mul(11) / 10).max(floor);
        }
        if bitrate <= current.bitrate {
            return None;
        }
        if bitrate >= requested.bitrate {
            self.finish();
        }
        Some(Profile {
            bitrate: bitrate.min(requested.bitrate),
            ..current
        })
    }
}

//! Bound the first burst on an unknown path. A pause must not discard the last
//! ACK-backed step or let a sequence of static keyframes probe for bandwidth.
use super::super::feedback::CURRENT_REPORT;
use super::{
    progress::{DRAIN_LAG, STABLE_DELTA},
    Feedback, Growth, Profile, QUALITY_FPS_FLOOR,
};
use std::time::{Duration, Instant};

const INITIAL_BITRATE: u32 = 1_800_000;
const BUSY_BITRATE: u64 = 2_400_000;
const MIN_BYTES: usize = 20 * 1024;
const MIN_FRAMES: u32 = 3;
const MAX_UNCONFIRMED_WINDOWS: u8 = 8;
const IDLE_WINDOWS: u8 = 2;
const RESUME_WINDOW: Duration = Duration::from_secs(15);
const TAIL_LAG: Duration = Duration::from_millis(500);
// Half a 30 fps frame at the initial rate. RTCP can sample just before
// those last few bytes of an otherwise drained scroll reach the viewer.
const TAIL_BYTES: u64 = INITIAL_BITRATE as u64 / 8 / 60;

#[derive(Clone, Copy)]
struct Resume {
    bitrate: u32,
    confirmed_at: Instant,
    lag: Duration,
}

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
    resume: Option<Resume>,
    awaiting_motion_ack: bool,
}

impl Probe {
    pub fn frame(&mut self, current: Profile, bytes: usize, drained: bool) -> Option<Profile> {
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
        self.resume = self
            .resume
            .filter(|step| drained && step.confirmed_at.elapsed() <= RESUME_WINDOW);
        let bitrate = self
            .resume
            .map_or(INITIAL_BITRATE, |step| step.bitrate)
            .min(current.bitrate);
        if bitrate == current.bitrate {
            self.finish();
            return None;
        }
        self.phase = Phase::Probing;
        self.awaiting_motion_ack = true;
        Some(budget(current, bitrate))
    }

    pub fn sample(&mut self, active: bool, received: bool) {
        self.first = None;
        self.frames = 0;
        self.bytes = 0;
        self.idle = if active {
            0
        } else {
            self.idle.saturating_add(1)
        };
        if matches!(self.phase, Phase::Done)
            && super::SAMPLE_PERIOD * u32::from(self.idle) >= RESUME_WINDOW
        {
            *self = Self::default();
        }
        if self.running() {
            self.awaiting_motion_ack |= active;
            self.unconfirmed = if received {
                0
            } else {
                self.unconfirmed.saturating_add(1)
            };
            self.windows = self.windows.saturating_add(1);
        }
    }

    pub fn running(&self) -> bool {
        matches!(self.phase, Phase::Probing)
    }

    pub fn finish(&mut self) {
        self.phase = Phase::Done;
        self.forget();
    }

    pub fn forget(&mut self) {
        self.resume = None;
    }

    /// The last packet of a short scroll may be acknowledged during the first
    /// quiet window. A drained queue can validate one step, never a whole ramp.
    pub fn confirmed(&self, feedback: Feedback) -> bool {
        let Some(r) = feedback.progress else {
            return false;
        };
        if !self.running() || !self.awaiting_motion_ack || r.received_at.elapsed() > CURRENT_REPORT
        {
            return false;
        }
        // Sampling and RR timers are independent. The stream can already have
        // stopped even when the 500 ms sample still contains moving frames.
        let lag = r.received_at.saturating_duration_since(r.value.sent);
        let drained = (r.value.pending == 0 && lag <= TAIL_LAG)
            || (self.idle > 0 && r.value.pending <= TAIL_BYTES && lag <= DRAIN_LAG);
        let matched = self.resume.is_some_and(|step| {
            step.confirmed_at.elapsed() <= RESUME_WINDOW
                && lag < step.lag + STABLE_DELTA
                && lag <= DRAIN_LAG
        });
        drained || matched
    }

    pub fn next(
        &mut self,
        profiles: (Profile, Profile),
        feedback: Feedback,
        growth: Growth,
    ) -> Option<Profile> {
        let (current, requested) = profiles;
        if self.unconfirmed >= MAX_UNCONFIRMED_WINDOWS {
            // Older peers without RR support must not be capped indefinitely.
            self.finish();
            return Some(requested);
        }
        let next = self.step(current.bitrate, feedback, growth);
        if self.idle >= IDLE_WINDOWS {
            // Applying the requested profile also forces a high quality IDR.
            // Keep the motion budget separate from this one still frame.
            *self = Self {
                resume: self.resume,
                ..Self::default()
            };
            return Some(requested);
        }
        let bitrate = next.filter(|_| self.idle == 0)?;
        if bitrate >= requested.bitrate {
            self.finish();
        }
        Some(budget(requested, bitrate.min(requested.bitrate)))
    }

    fn step(&mut self, current: u32, feedback: Feedback, growth: Growth) -> Option<u32> {
        feedback.loss?;
        if !self.awaiting_motion_ack || growth == Growth::Hold {
            return None;
        }
        self.awaiting_motion_ack = false;
        let mut bitrate = match growth {
            Growth::Fast => current * 7 / 5,
            _ => current * 11 / 10,
        };
        if let Some(capacity) = super::recent(feedback.capacity) {
            // A receiver cannot measure unused bandwidth. Test a smaller increment
            // only while new reports confirm low delay and no meaningful loss.
            let floor = if feedback.timely() {
                current * 6 / 5
            } else {
                0
            };
            bitrate = bitrate.min(capacity.saturating_mul(11) / 10).max(floor);
        }
        if let Some(rr) = feedback
            .progress
            .filter(|r| r.received_at.elapsed() <= CURRENT_REPORT)
        {
            let lag = rr.received_at.saturating_duration_since(rr.value.sent);
            if bitrate > current && (growth == Growth::Fast || lag <= DRAIN_LAG) {
                self.resume = Some(Resume {
                    bitrate,
                    confirmed_at: rr.received_at,
                    lag,
                });
            }
        }
        (self.windows >= 2 && bitrate > current).then_some(bitrate)
    }
}

/// Keep the requested pixels and spend fewer frames until the link can carry
/// them at the requested bits per frame. Manual frame rates stay unchanged.
pub(super) fn budget(mut requested: Profile, bitrate: u32) -> Profile {
    if requested.adaptive_fps {
        let fps = u64::from(requested.fps) * u64::from(bitrate) / u64::from(requested.bitrate);
        requested.fps = requested.fps.min((fps as u32).max(QUALITY_FPS_FLOOR));
    }
    requested.bitrate = bitrate;
    requested
}

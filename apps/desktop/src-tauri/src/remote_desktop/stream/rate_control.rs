use super::{
    feedback::{Feedback, NetworkReport},
    model::Profile,
    pacing::Delivery,
};
use std::time::{Duration, Instant};

const QUALITY_FPS_FLOOR: u32 = 30;
const FPS_STEP: u32 = 10;
const MIN_AUTO_FPS: u32 = 15;
const MIN_BITRATE: u32 = 200_000;
const RESOLUTIONS: [u32; 4] = [854, 1280, 1920, 2560];
const HEALTHY_SAMPLES: u8 = 3;
const CONGESTED_SAMPLES: u8 = 3;
const CHANGE_COOLDOWN: u8 = 2;
const BUSY_BITRATE_PERCENT: u32 = 70;
const MAX_FEEDBACK_AGE: Duration = Duration::from_secs(6);
pub(super) const SAMPLE_PERIOD: Duration = Duration::from_millis(500);
const ACTIVE_BITRATE: u32 = 1_500_000;
const ACTIVE_FRAMES: u64 = 3;
const BLOCKED_PAIR_TIME: Duration = Duration::from_millis(350);
const PRESSURE_SAMPLES: u8 = 2;
const RTT_INCREASE: Duration = Duration::from_millis(120);
const WRITE_STALL: Duration = Duration::from_millis(35);
const FRAME_STALL: Duration = Duration::from_millis(110);
const WRITER_SATURATION: Duration = Duration::from_millis(425);

/// Preserve pixels and per-frame quality by lowering frame rate first, then automatic resolution.
pub(super) struct RateController {
    requested: Profile,
    current: Profile,
    healthy: u8,
    congested_loss: u8,
    congested_capacity: u8,
    congested_queue: u8,
    congested_rtt: u8,
    cooldown: u8,
    last_loss: Option<Instant>,
    last_capacity: Option<Instant>,
    last_rtt: Option<Instant>,
    baseline_rtt: Option<Duration>,
}

impl RateController {
    pub fn new(profile: Profile) -> Self {
        Self {
            requested: profile,
            current: profile,
            healthy: 0,
            congested_loss: 0,
            congested_capacity: 0,
            congested_queue: 0,
            congested_rtt: 0,
            cooldown: 0,
            last_loss: None,
            last_capacity: None,
            last_rtt: None,
            baseline_rtt: None,
        }
    }

    pub fn observe(
        &mut self,
        feedback: Feedback,
        sent_bitrate: u32,
        delivery: Delivery,
    ) -> Option<Profile> {
        self.cooldown = self.cooldown.saturating_sub(1);
        let loss = fresh(feedback.loss, &mut self.last_loss);
        let capacity = fresh(feedback.capacity, &mut self.last_capacity);
        // A blocked writer can only finish two frames in 500 ms. Treat them as active when
        // they occupy most of the window without counting a single static refresh.
        let active = delivery.frames >= ACTIVE_FRAMES
            || (delivery.frames == 2 && delivery.occupied >= BLOCKED_PAIR_TIME);
        // A single periodic IDR on a static desktop can consume a substantial part of one interval.
        let demand = if delivery.packets == 0 || active {
            sent_bitrate
        } else {
            0
        };
        self.track_congestion(loss, capacity, demand);
        self.track_pressure(feedback, delivery, active);
        let network = self.congested_loss.max(self.congested_capacity);
        let congested = network.max(self.congested_queue).max(self.congested_rtt);
        if congested > 0 {
            self.healthy = 0;
            let emergency = active && congested >= PRESSURE_SAMPLES;
            if self.cooldown > 0 || (!emergency && network < CONGESTED_SAMPLES) {
                return None;
            }
            let ceiling = self.protection_limit(emergency, recent(feedback.capacity));
            self.congested_loss = 0;
            self.congested_capacity = 0;
            self.congested_queue = 0;
            self.congested_rtt = 0;
            return self.lower(ceiling);
        }
        // REMB and Receiver Reports have independent intervals. A capacity-only update must
        // neither erase a healthy loss sample nor count as another one.
        let loss = loss?;
        self.healthy = if loss < 0.01 {
            self.healthy.saturating_add(1)
        } else {
            0
        };
        if self.healthy < HEALTHY_SAMPLES || self.cooldown > 0 {
            return None;
        }
        self.healthy = 0;
        self.raise(recent(feedback.capacity), demand, active)
    }

    pub fn reset_network(&mut self) {
        self.healthy = 0;
        self.congested_loss = 0;
        self.congested_capacity = 0;
        self.congested_queue = 0;
        self.congested_rtt = 0;
        self.cooldown = 0;
        self.last_loss = None;
        self.last_capacity = None;
        self.last_rtt = None;
        self.baseline_rtt = None;
    }

    fn track_pressure(&mut self, feedback: Feedback, delivery: Delivery, active: bool) {
        // Only admitted repair attempts count. Repeated NACKs for expired data must not masquerade
        // as continuing loss. The write timer excludes intentional pacing and includes transport waits.
        let pressure = delivery.peak_write >= WRITE_STALL
            || delivery.peak_frame >= FRAME_STALL
            || delivery.occupied >= WRITER_SATURATION
            || (delivery.repairs >= 4 && delivery.repairs * 20 >= delivery.packets);
        self.congested_queue = if active && pressure {
            self.congested_queue.saturating_add(1)
        } else {
            0
        };
        if !active
            || self
                .last_rtt
                .is_some_and(|last| last.elapsed() > MAX_FEEDBACK_AGE)
        {
            self.congested_rtt = 0;
        }
        if let Some(rtt) = fresh(feedback.rtt, &mut self.last_rtt) {
            let baseline = self.baseline_rtt.unwrap_or(rtt).min(rtt);
            self.congested_rtt = if active && rtt > baseline + RTT_INCREASE {
                self.congested_rtt.saturating_add(1)
            } else {
                0
            };
            // ICE can change routes without replacing this peer. Protect once for a confirmed
            // step, then react to further growth or independent loss and writer pressure.
            self.baseline_rtt = Some(if self.congested_rtt >= PRESSURE_SAMPLES {
                rtt
            } else {
                baseline
            });
        }
    }

    fn protection_limit(&self, emergency: bool, capacity: Option<u32>) -> u32 {
        if !emergency {
            return self.current.bitrate;
        }
        let cut = self.current.bitrate * 7 / 10;
        if let Some(estimate) = capacity.filter(|_| self.congested_capacity >= PRESSURE_SAMPLES) {
            return cut.min(estimate.saturating_mul(9) / 10).max(MIN_BITRATE);
        }
        cut.max(MIN_BITRATE)
    }

    fn track_congestion(&mut self, loss: Option<f64>, capacity: Option<u32>, sent_bitrate: u32) {
        // Independently timed reports must neither erase nor duplicate the other source's evidence.
        if self
            .last_loss
            .is_some_and(|last| last.elapsed() > MAX_FEEDBACK_AGE)
        {
            self.congested_loss = 0;
        }
        if self
            .last_capacity
            .is_some_and(|last| last.elapsed() > MAX_FEEDBACK_AGE)
        {
            self.congested_capacity = 0;
        }
        if let Some(loss) = loss {
            self.congested_loss = if loss > 0.05 {
                self.congested_loss.saturating_add(1)
            } else {
                0
            };
        }
        if let Some(capacity) = capacity {
            // Idle traffic and periodic keyframes do not establish the link's bandwidth limit.
            let shortage =
                self.busy(sent_bitrate) && u64::from(capacity) * 5 < u64::from(sent_bitrate) * 4;
            self.congested_capacity = if shortage {
                self.congested_capacity.saturating_add(1)
            } else {
                0
            };
        }
    }

    fn busy(&self, sent_bitrate: u32) -> bool {
        sent_bitrate >= (self.current.bitrate * BUSY_BITRATE_PERCENT / 100).min(ACTIVE_BITRATE)
    }

    fn lower(&mut self, ceiling: u32) -> Option<Profile> {
        let mut next = self.current;
        if next.fps > QUALITY_FPS_FLOOR {
            next.fps = next.fps.saturating_sub(FPS_STEP).max(QUALITY_FPS_FLOOR);
        } else if self.requested.adaptive_resolution && next.width > RESOLUTIONS[0] {
            next.width = RESOLUTIONS
                .into_iter()
                .rev()
                .find(|width| *width < next.width)
                .unwrap_or(next.width);
        } else if self.requested.adaptive_fps && next.fps > MIN_AUTO_FPS {
            next.fps = next.fps.saturating_sub(FPS_STEP).max(MIN_AUTO_FPS);
        } else {
            next.bitrate = (next.bitrate * 7 / 10).max(MIN_BITRATE).min(ceiling);
            return self.change(next);
        }
        next.bitrate = self.bitrate_for(next).min(ceiling);
        self.change(next)
    }

    fn raise(&mut self, capacity: Option<u32>, sent_bitrate: u32, active: bool) -> Option<Profile> {
        let mut next = self.recovery_profile();
        if active {
            next.bitrate = next.bitrate.min(self.current.bitrate * 5 / 4);
        }
        // Preserve headroom for a busy stream; quiet streams can still recover from estimates
        // that are low precisely because little video data has been sent.
        if self.busy(sent_bitrate) && capacity.is_some_and(|capacity| capacity < next.bitrate) {
            return None;
        }
        self.change(next)
    }

    fn recovery_profile(&self) -> Profile {
        let mut next = self.current;
        let target = self.bitrate_for(next);
        if next.bitrate < target {
            next.bitrate = (next.bitrate * 5 / 4).min(target);
            return next;
        }
        let floor = QUALITY_FPS_FLOOR.min(self.requested.fps);
        if next.fps < floor {
            next.fps = (next.fps + FPS_STEP).min(floor);
        } else if next.width < self.requested.width {
            next.width = RESOLUTIONS
                .into_iter()
                .find(|width| *width > next.width)
                .unwrap_or(self.requested.width)
                .min(self.requested.width);
        } else {
            next.fps = (next.fps + FPS_STEP).min(self.requested.fps);
        }
        next.bitrate = self.bitrate_for(next);
        next
    }

    fn bitrate_for(&self, profile: Profile) -> u32 {
        let pixels_per_second = u64::from(profile.width).pow(2) * u64::from(profile.fps);
        let requested_pixels =
            u64::from(self.requested.width).pow(2) * u64::from(self.requested.fps);
        (u64::from(self.requested.bitrate) * pixels_per_second / requested_pixels)
            .max(u64::from(MIN_BITRATE)) as u32
    }

    fn change(&mut self, profile: Profile) -> Option<Profile> {
        if profile == self.current {
            return None;
        }
        self.current = profile;
        self.cooldown = CHANGE_COOLDOWN;
        Some(profile)
    }
}

fn fresh<T: Copy>(report: Option<NetworkReport<T>>, previous: &mut Option<Instant>) -> Option<T> {
    let report = report?;
    if *previous == Some(report.received_at) || report.received_at.elapsed() > MAX_FEEDBACK_AGE {
        return None;
    }
    *previous = Some(report.received_at);
    Some(report.value)
}

fn recent<T: Copy>(report: Option<NetworkReport<T>>) -> Option<T> {
    report
        .filter(|report| report.received_at.elapsed() <= MAX_FEEDBACK_AGE)
        .map(|report| report.value)
}

#[cfg(test)]
#[path = "rate_control_tests.rs"]
mod tests;

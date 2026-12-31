use super::{
    feedback::{Feedback, NetworkReport},
    model::Profile,
    pacing::Delivery,
};
use std::time::{Duration, Instant};

#[path = "rate_control_probe.rs"]
mod probe;
#[path = "rate_control_progress.rs"]
mod progress;
#[path = "rate_control_quality.rs"]
mod quality;
#[path = "rate_control_refresh.rs"]
mod refresh;

const QUALITY_FPS_FLOOR: u32 = 30;
const MIN_BITRATE: u32 = 200_000;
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
const NACK_BURST: u64 = 12;
const LIGHT_LOSS: f64 = 0.025;

#[derive(Clone, Copy, PartialEq)]
enum Growth {
    Hold,
    Cautious,
    Normal,
    Fast,
}

struct Traffic {
    active: bool,
    demand: u32,
}

impl Traffic {
    fn measured(sent_bitrate: u32, delivery: Delivery) -> Self {
        // A blocked writer may finish only two frames. An isolated static IDR
        // can be large, but it doesn't establish ongoing bandwidth demand.
        let active = delivery.frames >= ACTIVE_FRAMES
            || (delivery.frames == 2 && delivery.occupied >= BLOCKED_PAIR_TIME);
        let demand = if delivery.packets == 0 || active {
            sent_bitrate
        } else {
            0
        };
        Self { active, demand }
    }
}

/// Preserve pixels and per-frame quality by lowering frame rate first, then automatic resolution.
pub(super) struct RateController {
    requested: Profile,
    current: Profile,
    receiver: progress::Progress,
    probe: probe::Probe,
    refresh: refresh::Refresh,
    keyframes: u64,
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
            receiver: progress::Progress::default(),
            probe: probe::Probe::default(),
            refresh: refresh::Refresh::default(),
            keyframes: 0,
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

    pub fn startup_frame(&mut self, bytes: usize) -> Option<Profile> {
        if self.current != self.requested {
            return None;
        }
        let start = self
            .probe
            .frame(self.current, bytes, !self.receiver.hold_recovery())?;
        self.clear_pressure();
        self.receiver = progress::Progress::default();
        self.receiver.reduce(Instant::now());
        self.change(start)
    }

    pub fn observe(
        &mut self,
        mut feedback: Feedback,
        sent_bitrate: u32,
        delivery: Delivery,
    ) -> Option<Profile> {
        self.cooldown = self.cooldown.saturating_sub(1);
        let mut loss = fresh(feedback.loss, &mut self.last_loss);
        let mut capacity = fresh(feedback.capacity, &mut self.last_capacity);
        let traffic = Traffic::measured(sent_bitrate, delivery);
        self.probe.sample(traffic.active, loss.is_some());
        self.refresh.sample(&traffic, self.busy(traffic.demand));
        let limit = self.receiver_limit(feedback, loss, delivery);
        let draining = feedback.progress.is_some_and(|report| {
            report.received_at.elapsed() <= MAX_FEEDBACK_AGE && self.receiver.draining(report)
        });
        if draining {
            // Ignore only late RR evidence. Local write stalls and independent REMB
            // updates must still be able to trigger another reduction.
            loss = None;
            feedback.rtt = None;
            self.congested_loss = 0;
            self.congested_rtt = 0;
        } else if let Some(limit) = limit.filter(|_| traffic.active) {
            self.healthy = 0;
            // A ramp step can overshoot the path in a single window. A fresh report of
            // queue growth must be able to stop that probe before another 500 ms elapses.
            let probing = self.probe.running() && loss.is_some() && feedback.progress.is_some();
            if (self.cooldown == 0 || probing) && limit < self.current.bitrate {
                self.clear_pressure();
                self.receiver.reduce(Instant::now());
                return self.lower(limit, feedback.progress.is_some());
            }
        }
        if feedback.timely() && traffic.active && !draining {
            self.congested_capacity = 0;
            self.congested_rtt = 0;
            capacity = None;
            feedback.rtt = feedback.rtt.filter(|report| report.value < RTT_INCREASE);
        }
        self.track_congestion(loss, capacity, traffic.demand);
        self.track_pressure(feedback, delivery, traffic.active);
        feedback.loss = feedback.loss.filter(|_| loss.is_some());
        self.evaluate(feedback, delivery, traffic, draining)
    }

    fn evaluate(
        &mut self,
        mut feedback: Feedback,
        delivery: Delivery,
        traffic: Traffic,
        draining: bool,
    ) -> Option<Profile> {
        let held = !draining && feedback.progress.is_some() && self.receiver.hold_recovery();
        let burst = delivery.new_requests >= NACK_BURST;
        let loss_pressure = burst || feedback.loss.is_some_and(|v| v.value >= LIGHT_LOSS);
        if held || loss_pressure {
            self.refresh.cancel();
        }
        // A late acknowledgement for the last scroll can see a whole static
        // IDR pending. Reuse the step only if it drains before motion resumes.
        let moving_queue = held && (traffic.active || self.probe.running());
        if moving_queue || loss_pressure {
            self.probe.forget();
        }
        if held || draining || burst {
            self.healthy = 0;
            feedback.loss = None;
        }
        let growth = self.growth(feedback, delivery);
        self.adjust(feedback, growth, traffic)
    }

    fn growth(&self, feedback: Feedback, delivery: Delivery) -> Growth {
        let Some(report) = feedback.loss else {
            return Growth::Hold;
        };
        let stable = feedback.progress.is_some() && self.receiver.stable();
        if stable
            && delivery.frames >= ACTIVE_FRAMES
            && !feedback.timely()
            && self
                .receiver
                .pause_probe(report.received_at, self.current.bitrate)
        {
            return Growth::Hold;
        }
        if report.value < 0.01 {
            if !feedback.timely() && self.receiver.recent_queue(report.received_at) {
                return Growth::Cautious;
            }
            return if feedback.timely() || stable || self.probe.confirmed(feedback) {
                Growth::Fast
            } else {
                Growth::Normal
            };
        }
        // Small random losses can persist even on an uncongested relay. Only
        // test a small increase with independent, current evidence of delivery.
        if report.value < LIGHT_LOSS
            && stable
            && delivery.new_requests < NACK_BURST
            && delivery.repairs * 40 <= delivery.packets
        {
            return Growth::Cautious;
        }
        Growth::Hold
    }

    fn receiver_limit(
        &mut self,
        feedback: Feedback,
        loss: Option<f64>,
        delivery: Delivery,
    ) -> Option<u32> {
        let refresh = feedback.keyframes != self.keyframes;
        if refresh {
            self.refresh.cancel();
        }
        self.keyframes = feedback.keyframes;
        let limit = match (feedback.progress, loss) {
            (Some(report), Some(loss)) => self.receiver.limit(report, loss),
            // A severely delayed RR can fall outside the fixed packet history.
            (_, Some(loss)) if loss >= progress::SEVERE_LOSS => {
                Some((f64::from(self.current.bitrate) * (1.0 - loss)) as u32)
            }
            _ => None,
        };
        // A PLI alone can be a decoder reset. Count each newly NACKed packet just once,
        // including packets that couldn't be admitted under the repair byte budget.
        let burst =
            delivery.new_requests >= NACK_BURST && delivery.new_requests * 5 >= delivery.packets;
        let fallback = (refresh && burst).then_some(self.current.bitrate / 2);
        limit.or(fallback).map(|rate| rate.max(MIN_BITRATE))
    }

    fn adjust(&mut self, feedback: Feedback, growth: Growth, traffic: Traffic) -> Option<Profile> {
        let network = self.congested_loss.max(self.congested_capacity);
        let congested = network.max(self.congested_queue).max(self.congested_rtt);
        if congested > 0 {
            self.healthy = 0;
            self.probe.forget();
            self.refresh.cancel();
            let emergency = traffic.active && congested >= PRESSURE_SAMPLES;
            if self.cooldown > 0 || (!emergency && network < CONGESTED_SAMPLES) {
                return None;
            }
            let ceiling = self.protection_limit(emergency, recent(feedback.capacity));
            self.clear_pressure();
            return self.lower(ceiling, feedback.progress.is_some());
        }
        if self.probe.running() {
            if self.receiver.hold_recovery() && recent(feedback.progress).is_some() {
                return None;
            }
            let next = self
                .probe
                .next((self.current, self.requested), feedback, growth)?;
            return self.change(next);
        }
        // REMB and Receiver Reports have independent intervals. A capacity-only update must
        // neither erase a healthy loss sample nor count as another one.
        feedback.loss?;
        self.healthy = if growth != Growth::Hold {
            self.healthy.saturating_add(1)
        } else {
            0
        };
        if self.healthy < HEALTHY_SAMPLES || self.cooldown > 0 {
            return None;
        }
        self.healthy = 0;
        self.raise(feedback, traffic, growth)
    }

    pub fn take_refresh(&mut self, feedback: Feedback) -> bool {
        !self.probe.running() && self.refresh.take(feedback)
    }

    pub fn reset_network(&mut self) -> Option<Profile> {
        // A fresh peer needs a still frame and its own bounded motion probe.
        let changed = self.current != self.requested;
        *self = Self::new(self.requested);
        changed.then_some(self.requested)
    }

    fn clear_pressure(&mut self) {
        self.congested_loss = 0;
        self.congested_capacity = 0;
        self.congested_queue = 0;
        self.congested_rtt = 0;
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

    fn change(&mut self, profile: Profile) -> Option<Profile> {
        if profile == self.current {
            return None;
        }
        self.current = profile;
        self.refresh.cancel();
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

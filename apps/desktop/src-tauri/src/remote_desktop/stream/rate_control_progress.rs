//! Identify queue growth outside the sender (e.g. a Wi-Fi AP). UDP writes can keep
//! completing immediately while the receiver falls seconds behind without losing a packet.
use super::super::feedback::CURRENT_REPORT;
use super::super::pacing::Receipt;
use super::{NetworkReport, MAX_FEEDBACK_AGE, MIN_BITRATE};
use std::time::{Duration, Instant};

const MIN_WINDOW: Duration = Duration::from_millis(250);
const MIN_GROWTH: Duration = Duration::from_millis(130);
pub(super) const STABLE_DELTA: Duration = Duration::from_millis(35);
pub(super) const DRAIN_LAG: Duration = Duration::from_millis(250);
const SETTLING_PERIOD: Duration = Duration::from_secs(4);
const CAUTIOUS_PERIOD: Duration = Duration::from_secs(10);
const PROBE_PAUSE: Duration = Duration::from_secs(7);
const STARTUP_LAG: Duration = Duration::from_millis(450);
const MIN_PENDING: u64 = 24_000;
pub(super) const SEVERE_LOSS: f64 = 0.2;
const DRAIN_FRACTION: f64 = 0.75;
const PROBE_FRACTION: f64 = 0.80;

#[derive(Default)]
pub(super) struct Progress {
    previous: Option<NetworkReport<Receipt>>,
    reduced_at: Option<Instant>,
    queued_at: Option<Instant>,
    probe_threshold: Option<u32>,
    hold_recovery: bool,
    stable: bool,
}

impl Progress {
    /// Ignore pressure and recovery from an older rate while the queue drains.
    pub fn draining(&self, report: NetworkReport<Receipt>) -> bool {
        self.reduced_at.is_some_and(|cut| report.value.sent < cut)
    }

    pub fn reduce(&mut self, received_at: Instant) {
        self.reduced_at = Some(received_at);
        self.hold_recovery = true;
    }

    pub fn hold_recovery(&self) -> bool {
        self.hold_recovery
    }

    /// A longer round trip is safe for probing only while successive reports
    /// acknowledge new video without building a queue.
    pub fn stable(&self) -> bool {
        self.stable && !self.hold_recovery
    }

    /// A drained keyframe burst can be followed by a healthy report even when
    /// there is little spare capacity. Avoid the next large probe on this path.
    pub fn recent_queue(&self, at: Instant) -> bool {
        self.queued_at
            .is_some_and(|queued| at.saturating_duration_since(queued) < CAUTIOUS_PERIOD)
    }

    /// Near measured throughput, the IDR forced by a tiny increase can refill
    /// the queue. Leave a few seconds to drain, then allow a cautious probe.
    pub fn pause_probe(&self, at: Instant, bitrate: u32) -> bool {
        self.probe_threshold.is_some_and(|rate| bitrate >= rate)
            && self
                .queued_at
                .is_some_and(|queued| at.saturating_duration_since(queued) < PROBE_PAUSE)
    }

    pub fn limit(&mut self, report: NetworkReport<Receipt>, loss: f64) -> Option<u32> {
        self.stable = false;
        let current = report.value;
        let lag = report.received_at.saturating_duration_since(current.sent);
        let Some(previous) = self.previous else {
            self.hold_recovery = false;
            self.previous = Some(report);
            // The first Android RR may already be several hundred ms behind. Require
            // a pronounced deficit to avoid mistaking a normal relay RTT for a queue.
            let elapsed = report
                .received_at
                .saturating_duration_since(current.started);
            let behind = lag >= STARTUP_LAG
                && current.pending >= MIN_PENDING
                && current.pending > 2 * current.bytes;
            return (behind || loss >= SEVERE_LOSS)
                .then(|| target(current.bytes, elapsed, loss, DRAIN_FRACTION))
                .flatten();
        };
        let elapsed = report
            .received_at
            .saturating_duration_since(previous.received_at);
        let previous_lag = previous
            .received_at
            .saturating_duration_since(previous.value.sent);
        let growth = lag.saturating_sub(previous_lag);
        let backlog_grew = current.pending.saturating_sub(previous.value.pending) >= MIN_PENDING;
        if growth >= STABLE_DELTA
            && (backlog_grew || growth >= STABLE_DELTA * 2)
            && current.pending >= MIN_PENDING
            && !self.draining(report)
        {
            self.queued_at = Some(report.received_at);
            self.probe_threshold = current
                .bytes
                .checked_sub(previous.value.bytes)
                .filter(|bytes| *bytes > 0)
                .and_then(|bytes| target(bytes, elapsed, loss, PROBE_FRACTION));
        }
        if elapsed < MIN_WINDOW {
            // Too close for a rate estimate, but already enough to suspend further increases.
            self.hold_recovery |= current.pending >= MIN_PENDING && growth >= STABLE_DELTA;
            return None;
        }
        // Suppress upward probes until the queue drains. A new route can have a
        // permanently higher RTT, so a settled high baseline must eventually recover.
        let settling = self.reduced_at.is_some_and(|cut| {
            lag > DRAIN_LAG
                && (current.sent.saturating_duration_since(cut) < SETTLING_PERIOD
                    || lag.abs_diff(previous_lag) >= STABLE_DELTA)
        });
        self.hold_recovery = current.pending >= MIN_PENDING && (settling || growth >= STABLE_DELTA);
        self.stable = report.received_at.elapsed() <= CURRENT_REPORT
            && elapsed <= MAX_FEEDBACK_AGE
            && current.bytes > previous.value.bytes
            && current.sent > previous.value.sent
            && lag < STARTUP_LAG
            && !settling
            && growth < STABLE_DELTA;
        let behind =
            growth >= MIN_GROWTH && growth >= elapsed / 12 && current.pending >= MIN_PENDING;
        // Accumulate smaller increases instead of missing a sustained 10% overload.
        if !self.hold_recovery
            || growth < STABLE_DELTA
            || elapsed >= SETTLING_PERIOD
            || behind
            || loss >= SEVERE_LOSS
        {
            self.previous = Some(report);
        }
        if !behind && loss < SEVERE_LOSS {
            return None;
        }
        target(
            current.bytes.checked_sub(previous.value.bytes)?,
            elapsed,
            loss,
            DRAIN_FRACTION,
        )
    }
}

fn target(bytes: u64, elapsed: Duration, loss: f64, fraction: f64) -> Option<u32> {
    if !(MIN_WINDOW..=MAX_FEEDBACK_AGE).contains(&elapsed) {
        return None;
    }
    // Highest sequence includes gaps. Discount reported loss and leave headroom
    // for draining outstanding video, retransmissions, control and audio.
    let delivered = bytes as f64 * 8.0 * (1.0 - loss) / elapsed.as_secs_f64();
    Some(((delivered * fraction) as u32).max(MIN_BITRATE))
}

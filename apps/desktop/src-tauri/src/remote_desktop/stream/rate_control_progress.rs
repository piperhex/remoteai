//! Identify queue growth outside the sender (e.g. a Wi-Fi AP). UDP writes can keep
//! completing immediately while the receiver falls seconds behind without losing a packet.
use super::super::pacing::Receipt;
use super::{NetworkReport, MAX_FEEDBACK_AGE, MIN_BITRATE};
use std::time::{Duration, Instant};

const MIN_WINDOW: Duration = Duration::from_millis(250);
const MIN_GROWTH: Duration = Duration::from_millis(130);
const STABLE_DELTA: Duration = Duration::from_millis(35);
const DRAIN_LAG: Duration = Duration::from_millis(250);
const SETTLING_PERIOD: Duration = Duration::from_secs(4);
const STARTUP_LAG: Duration = Duration::from_millis(450);
const MIN_PENDING: u64 = 24_000;
pub(super) const SEVERE_LOSS: f64 = 0.2;
const DRAIN_FRACTION: f64 = 0.75;

#[derive(Default)]
pub(super) struct Progress {
    previous: Option<NetworkReport<Receipt>>,
    reduced_at: Option<Instant>,
    hold_recovery: bool,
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

    pub fn limit(&mut self, report: NetworkReport<Receipt>, loss: f64) -> Option<u32> {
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
                .then(|| target(current.bytes, elapsed, loss))
                .flatten();
        };
        let elapsed = report
            .received_at
            .saturating_duration_since(previous.received_at);
        let previous_lag = previous
            .received_at
            .saturating_duration_since(previous.value.sent);
        let growth = lag.saturating_sub(previous_lag);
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
        )
    }
}

fn target(bytes: u64, elapsed: Duration, loss: f64) -> Option<u32> {
    if !(MIN_WINDOW..=MAX_FEEDBACK_AGE).contains(&elapsed) {
        return None;
    }
    // Highest sequence includes gaps. Discount reported loss and leave headroom
    // for draining outstanding video, retransmissions, control and audio.
    let delivered = bytes as f64 * 8.0 * (1.0 - loss) / elapsed.as_secs_f64();
    Some(((delivered * DRAIN_FRACTION) as u32).max(MIN_BITRATE))
}

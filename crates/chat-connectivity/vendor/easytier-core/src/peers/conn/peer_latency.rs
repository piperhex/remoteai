use parking_lot::Mutex;

use crate::tunnel::stats::WindowLatency;

// Match the chat multiplexer. Native probes back off independently, so count real
// round trips instead of counting repeated reads of the same averaged statistic.
const SWITCH_SAMPLES: usize = 3;
const LOW_LATENCY_US: u32 = 30_000;
const MIN_GAIN_US: u32 = 20_000;
const MIN_GAIN_DIVISOR: u32 = 5;

pub(super) struct PeerLatency {
    average: WindowLatency,
    recent: Mutex<[u32; SWITCH_SAMPLES]>,
}

impl PeerLatency {
    pub(super) fn new() -> Self {
        Self {
            average: WindowLatency::new(15),
            recent: Mutex::new([0; SWITCH_SAMPLES]),
        }
    }

    pub(super) fn average_us(&self) -> u64 {
        self.average.get_latency_us()
    }

    pub(super) fn record(&self, rtt_us: Option<u32>) {
        let Some(rtt_us) = rtt_us else {
            // An echo can confirm liveness without providing a measured round trip.
            self.recent.lock().fill(0);
            return;
        };
        self.average.record_latency(rtt_us);
        let mut recent = self.recent.lock();
        recent.rotate_left(1);
        recent[SWITCH_SAMPLES - 1] = rtt_us;
    }

    /// A replacement must beat this upper bound on every recent probe.
    pub(super) fn switch_limit_us(&self) -> Option<u32> {
        let best = self.recent.lock().iter().copied().min()?;
        (best > LOW_LATENCY_US).then(|| best - MIN_GAIN_US.max(best / MIN_GAIN_DIVISOR))
    }

    pub(super) fn worst_recent_us(&self) -> Option<u32> {
        let recent = self.recent.lock();
        if recent.contains(&0) {
            return None;
        }
        recent.iter().copied().max()
    }
}

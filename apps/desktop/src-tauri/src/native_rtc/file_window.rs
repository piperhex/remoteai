//! File and chat DataChannels share one SCTP send queue. Limit outstanding file bytes on a
//! congested peer without using a slow-link cap on a fast LAN. Only count time spent sending.
use std::time::Duration;

const KIB: usize = 1024;
const SAMPLE_BYTES: usize = 256 * KIB;
const START: usize = 128 * KIB;
const SLOW: usize = 96 * KIB;
// Refill at eight 16 KiB records, keeping up to four more in flight on a shared peer.
const NORMAL: usize = 192 * KIB;
// Allow one full batch in flight before the next refill. A standalone file peer's 1 MiB
// window can saturate the shared SCTP queue while chat probes are waiting to be sent.
const EXTENDED: usize = SAMPLE_BYTES + REFILL_BYTES;
// Require two complete 1 MiB block credits before changing between normal and long-RTT windows.
const TRANSITION_SAMPLES: u8 = 8;
const REFILL_BYTES: usize = 64 * KIB;
const FAST_SAMPLE_MS: u128 = 16;
const BACKOFF_MS: u128 = 160;
// The first sample includes SCTP slow start. A distant peer can take several round trips
// per sample with the smallest window, so let it recover before testing for expansion.
const RECOVERY_MS: u128 = 300;
const CONGESTED_MS: u128 = 400;

/// The channel's existing send lock protects both the high watermark and its sampling state.
pub(super) struct SendWindow {
    pub high: usize,
    shared: bool,
    bytes: usize,
    elapsed: Duration,
    streak: u8,
}

impl SendWindow {
    pub fn new(high: usize) -> Self {
        Self {
            high,
            shared: false,
            bytes: 0,
            elapsed: Duration::ZERO,
            streak: 0,
        }
    }

    pub fn begin_shared(&mut self) -> Option<usize> {
        if self.shared {
            return None;
        }
        self.shared = true;
        self.resize(START)
    }

    /// Return a new low watermark only on a transition. Sample a full batch worth of records
    /// across IPC calls so short final records, disk I/O and gaps between requests do not skew it.
    pub fn sent(&mut self, bytes: usize, elapsed: Duration) -> Option<usize> {
        self.bytes += bytes;
        self.elapsed += elapsed;
        if self.bytes < SAMPLE_BYTES {
            return None;
        }
        let millis = self.elapsed.as_millis();
        self.bytes = 0;
        self.elapsed = Duration::ZERO;
        let high = match millis {
            CONGESTED_MS.. => SLOW,
            RECOVERY_MS.. if self.high == SLOW => SLOW,
            BACKOFF_MS.. => NORMAL,
            FAST_SAMPLE_MS.. if matches!(self.high, NORMAL | EXTENDED) => EXTENDED,
            _ => NORMAL,
        };
        // A brief slowdown must not expand the queue for every subsequent file. Require sustained
        // samples in both directions, but always react to congestion immediately.
        if millis < BACKOFF_MS
            && matches!((self.high, high), (NORMAL, EXTENDED) | (EXTENDED, NORMAL))
        {
            self.streak += 1;
            if self.streak < TRANSITION_SAMPLES {
                return None;
            }
        }
        self.streak = 0;
        self.resize(high)
    }

    fn resize(&mut self, high: usize) -> Option<usize> {
        if self.high == high {
            return None;
        }
        self.high = high;
        Some(high - REFILL_BYTES)
    }
}

#[cfg(test)]
mod tests {
    use super::super::FILE_HIGH_WATER_BYTES;
    use super::*;

    #[test]
    fn keeps_a_fast_peer_bounded_and_ignores_isolated_stalls() {
        let mut window = SendWindow::new(FILE_HIGH_WATER_BYTES);
        assert_eq!(window.begin_shared(), Some(64 * KIB));
        assert_eq!(
            window.sent(SAMPLE_BYTES, Duration::from_millis(20)),
            Some(128 * KIB)
        );
        assert_eq!(window.begin_shared(), None);
        for ms in [11, 20, 24, 9, 18, 40, 14] {
            assert_eq!(window.sent(SAMPLE_BYTES, Duration::from_millis(ms)), None);
        }
        assert_eq!(window.high, NORMAL);
    }

    #[test]
    fn a_single_delayed_block_cannot_expand_later_downloads() {
        let mut window = SendWindow::new(FILE_HIGH_WATER_BYTES);
        window.begin_shared();
        window.sent(SAMPLE_BYTES, Duration::from_millis(10));
        for ms in [19, 18, 23, 17, 11, 12, 15, 8] {
            window.sent(SAMPLE_BYTES, Duration::from_millis(ms));
            assert_eq!(window.high, NORMAL);
        }
    }

    #[test]
    fn a_fast_route_recovers_from_an_expanded_window_without_a_timeout() {
        let mut window = SendWindow::new(FILE_HIGH_WATER_BYTES);
        window.begin_shared();
        for _ in 0..12 {
            window.sent(SAMPLE_BYTES, Duration::from_millis(32));
        }
        assert_eq!(window.high, EXTENDED);
        for _ in 0..12 {
            window.sent(SAMPLE_BYTES, Duration::from_millis(10));
        }
        assert_eq!(window.high, NORMAL);
    }

    #[test]
    fn sustained_waits_expand_the_window_but_reserve_room_for_chat() {
        let mut window = SendWindow::new(FILE_HIGH_WATER_BYTES);
        window.begin_shared();
        window.sent(SAMPLE_BYTES, Duration::from_millis(30));
        for _ in 1..TRANSITION_SAMPLES {
            assert_eq!(window.sent(SAMPLE_BYTES, Duration::from_millis(30)), None);
        }
        assert_eq!(
            window.sent(SAMPLE_BYTES, Duration::from_millis(30)),
            Some(256 * KIB)
        );
        assert_eq!(window.high, 320 * KIB);
        assert_eq!(window.sent(SAMPLE_BYTES, Duration::from_millis(80)), None);
        assert_eq!(
            window.sent(SAMPLE_BYTES, Duration::from_millis(180)),
            Some(128 * KIB)
        );
        assert_eq!(window.sent(SAMPLE_BYTES, Duration::from_millis(80)), None);
    }

    #[test]
    fn slow_start_does_not_pin_a_high_latency_route_to_the_smallest_queue() {
        let mut window = SendWindow::new(FILE_HIGH_WATER_BYTES);
        window.begin_shared();
        // The first SCTP round may include several slow-start flights.
        for ms in [342, 260, 280, 217] {
            window.sent(SAMPLE_BYTES, Duration::from_millis(ms));
        }
        assert_eq!(window.high, NORMAL);
        for ms in [86, 105, 77, 91, 114, 89, 137, 61] {
            window.sent(SAMPLE_BYTES, Duration::from_millis(ms));
        }
        assert!(window.high > NORMAL && window.high < FILE_HIGH_WATER_BYTES);
    }

    #[test]
    fn a_recovered_but_distant_peer_can_leave_the_smallest_queue() {
        let mut window = SendWindow::new(FILE_HIGH_WATER_BYTES);
        window.begin_shared();
        window.sent(SAMPLE_BYTES, Duration::from_millis(920));
        assert_eq!(window.high, SLOW);
        for ms in [242, 251, 204, 262] {
            window.sent(SAMPLE_BYTES, Duration::from_millis(ms));
        }
        assert_eq!(window.high, NORMAL);
    }

    #[test]
    fn sustained_congestion_reserves_room_for_chat_until_pressure_eases() {
        let mut window = SendWindow::new(FILE_HIGH_WATER_BYTES);
        window.begin_shared();
        for _ in 0..15 {
            assert_eq!(window.sent(16 * KIB, Duration::from_millis(45)), None);
        }
        assert_eq!(
            window.sent(16 * KIB, Duration::from_millis(45)),
            Some(32 * KIB)
        );
        assert_eq!(window.high, SLOW);
        assert_eq!(window.sent(SAMPLE_BYTES, Duration::from_millis(350)), None);
        assert_eq!(
            window.sent(SAMPLE_BYTES, Duration::from_millis(80)),
            Some(128 * KIB)
        );
        assert_eq!(window.sent(SAMPLE_BYTES, Duration::from_millis(15)), None);
    }
}

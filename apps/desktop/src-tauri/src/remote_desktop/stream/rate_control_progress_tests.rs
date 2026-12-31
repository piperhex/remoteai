use super::super::super::pacing::Receipt;
use super::*;

#[path = "rate_control_relay_tests.rs"]
mod relay;

const RATE: u32 = 8_000_000;

fn requested() -> Profile {
    Profile {
        width: 1920,
        fps: 120,
        bitrate: RATE,
        adaptive_fps: false,
        adaptive_resolution: false,
        ..profile()
    }
}

fn sending() -> Delivery {
    Delivery {
        frames: 60,
        packets: 400,
        ..Default::default()
    }
}

// Constant 8 Mbps => 1000 original bytes per millisecond. The tuple records
// (wall time when RR arrived, time when its highest sequence was sent).
fn receipt(started: Instant, times: (u64, u64), loss: f64) -> Feedback {
    let (received, sent) = times;
    let received_at = started + Duration::from_millis(received);
    let value = Receipt {
        started,
        sent: started + Duration::from_millis(sent),
        bytes: sent * 1000,
        pending: (received - sent) * 1000,
    };
    Feedback {
        progress: Some(NetworkReport { value, received_at }),
        loss: Some(NetworkReport {
            value: loss,
            received_at,
        }),
        ..Default::default()
    }
}

#[test]
fn a_lossless_wifi_queue_can_fill_long_before_nack_or_pli() {
    let mut rate = RateController::new(requested());
    let start = Instant::now() - Duration::from_secs(1);
    let first = receipt(start, (1000, 250), 0.0);
    let cut = rate.observe(first, RATE, sending()).unwrap();
    println!("8 Mbps sent, 2 Mbps received, 750 ms lag, 0 loss => {cut:?}");
    assert_eq!((cut.bitrate, cut.width, cut.fps), (1_500_000, 1920, 120));
    // The reports are fresh, but they describe packets from before the rate change.
    for elapsed in [1500, 2000, 2500, 3000, 3500] {
        let old = receipt(start, (elapsed, elapsed / 4), 0.4);
        assert!(rate.observe(old, cut.bitrate, sending()).is_none());
    }
    for elapsed in [4500, 5000, 5500] {
        let healthy = receipt(start, (elapsed, elapsed - 15), 0.0);
        rate.observe(healthy, cut.bitrate, sending());
    }
    assert_eq!(rate.current.bitrate, cut.bitrate * 5 / 4);
}

#[test]
fn growth_between_reports_detects_a_bandwidth_drop_without_local_write_stalls() {
    let mut rate = RateController::new(requested());
    let start = Instant::now();
    for time in [500, 1000, 1500] {
        let stable = receipt(start, (time, time - 30), 0.0);
        assert!(rate.observe(stable, RATE, sending()).is_none());
    }
    let queued = receipt(start, (2000, 1595), 0.0);
    let cut = rate.observe(queued, RATE, sending()).unwrap();
    assert_eq!(cut.bitrate, 1_500_000);
    for _ in 0..6 {
        assert!(rate.observe(queued, cut.bitrate, sending()).is_none());
    }
}

#[test]
fn stable_relay_delay_and_single_refreshes_do_not_look_like_congestion() {
    let mut rate = RateController::new(requested());
    let start = Instant::now();
    let still = Delivery {
        frames: 1,
        ..sending()
    };
    for time in [1000, 1600, 2200, 2800] {
        let stable = receipt(start, (time, time - 380), 0.0);
        assert!(rate.observe(stable, RATE, sending()).is_none());
    }
    for time in [3800, 4800, 5800] {
        let quiet = receipt(start, (time, time / 2), 0.0);
        assert!(rate.observe(quiet, RATE, still).is_none());
    }
}

#[test]
fn severe_loss_discounts_missing_bytes_and_survives_evicted_history() {
    let mut rate = RateController::new(requested());
    let loss = receipt(Instant::now(), (1000, 980), 0.75);
    let next = rate.observe(loss, RATE, sending()).unwrap();
    assert_eq!(next.bitrate, 1_470_000);
    let mut rate = RateController::new(requested());
    let next = rate.observe(feedback(0.75), RATE, sending()).unwrap();
    assert_eq!(next.bitrate, 2_000_000);
    assert_eq!(next.width, 1920);
}

#[test]
fn old_reports_do_not_suppress_independent_writer_protection() {
    let start = Instant::now() - Duration::from_secs(1);
    let mut rate = RateController::new(requested());
    let queued = receipt(start, (1000, 250), 0.0);
    let cut = rate.observe(queued, RATE, sending()).unwrap();
    let stalled = Delivery {
        peak_write: WRITE_STALL,
        ..sending()
    };
    assert!(rate.observe(queued, cut.bitrate, stalled).is_none());
    let next = rate.observe(queued, cut.bitrate, stalled).unwrap();
    assert!(next.bitrate < cut.bitrate);
}

#[test]
fn receiver_requests_require_independent_evidence_of_video_loss() {
    let mut rate = RateController::new(requested());
    let mut receiver = Feedback::default();
    for _ in 0..4 {
        receiver.keyframes += 1;
        assert!(rate.observe(receiver, RATE, sending()).is_none());
    }
    let unrepaired = Delivery {
        new_requests: 120,
        repair_requests: 600,
        ..sending()
    };
    assert!(rate.observe(receiver, RATE, unrepaired).is_none());
    receiver.keyframes += 1;
    let next = rate.observe(receiver, RATE, unrepaired).unwrap();
    assert_eq!(next.bitrate, RATE / 2);
    for _ in 0..4 {
        assert!(rate.observe(receiver, RATE, unrepaired).is_none());
    }
}

fn start_probe(rate: &mut RateController) {
    for _ in 0..2 {
        assert!(rate.startup_frame(12_000).is_none());
    }
    let next = rate.startup_frame(12_000).unwrap();
    assert_eq!((next.bitrate, next.width, next.fps), (1_800_000, 1920, 120));
}

#[test]
fn static_startup_waits_for_sustained_motion_and_preserves_manual_limits() {
    let mut rate = RateController::new(requested());
    let still = Delivery {
        frames: 1,
        ..sending()
    };
    for _ in 0..8 {
        assert!(rate.startup_frame(200_000).is_none());
        assert!(rate.observe(feedback(0.0), RATE, still).is_none());
    }
    for _ in 0..60 {
        assert!(rate.startup_frame(600).is_none());
    }
    assert!(rate.observe(feedback(0.0), 600_000, sending()).is_none());
    start_probe(&mut rate);
    let start = Instant::now();
    for time in [500, 1000, 1500, 2000, 2500, 3000] {
        let healthy = receipt(start, (time, time - 15), 0.0);
        let before = rate.current;
        rate.observe(healthy, before.bitrate, sending());
        println!("Startup +{time}ms => {:?}", rate.current);
        assert!(rate.current.bitrate <= before.bitrate * 7 / 5);
        assert_eq!(rate.current.fps, 120);
    }
    assert_eq!(rate.current, requested());
    assert!(rate.startup_frame(100_000).is_none());
}

#[test]
fn probe_times_out_without_rtcp_and_rearms_after_idle_or_route_change() {
    let mut rate = RateController::new(requested());
    start_probe(&mut rate);
    for _ in 0..8 {
        rate.observe(Feedback::default(), rate.current.bitrate, sending());
    }
    assert_eq!(rate.current, requested());
    rate.reset_network();
    start_probe(&mut rate);
    for _ in 0..3 {
        rate.observe(Feedback::default(), 0, Delivery::default());
    }
    assert_eq!(rate.current, requested());
    start_probe(&mut rate);
}

#[test]
fn startup_keeps_manual_fps_on_the_first_confirmed_cut() {
    let mut rate = RateController::new(requested());
    start_probe(&mut rate);
    let start = Instant::now();
    let first = receipt(start, (500, 490), 0.0);
    assert!(rate.observe(first, 1_800_000, sending()).is_none());
    let next = receipt(start, (1000, 590), 0.0);
    let cut = rate.observe(next, 1_800_000, sending()).unwrap();
    assert_eq!((cut.bitrate, cut.width, cut.fps), (1_200_000, 1920, 120));
}

#[test]
fn current_video_progress_outweighs_delayed_rtt_and_low_estimates_without_masking_a_new_drop() {
    let mut rate = RateController::new(requested());
    let start = Instant::now();
    let initial = receipt(start, (500, 490), 0.0);
    rate.observe(initial, RATE, sending());
    // After the Wi-Fi queue drains, the SR still echoes 165 ms RTT while the
    // highest original video packet is already only 8-15 ms old.
    for (time, sent) in [(1000, 985), (1500, 1492), (2000, 1985)] {
        let healthy = Feedback {
            rtt: Some(report(Duration::from_millis(165))),
            capacity: Some(report(1_500_000)),
            ..receipt(start, (time, sent), 0.0)
        };
        assert!(rate.observe(healthy, RATE, sending()).is_none());
    }
    let delayed = receipt(start, (2500, 2110), 0.0);
    let protected = rate.observe(delayed, RATE, sending()).unwrap();
    assert_eq!((protected.bitrate, protected.fps), (1_500_000, 120));
}

#[test]
fn probe_outgrows_a_low_estimate_only_with_current_low_delay_reports() {
    let mut rate = RateController::new(requested());
    start_probe(&mut rate);
    let start = Instant::now();
    for time in (500..=6000).step_by(500) {
        let before = rate.current.bitrate;
        let healthy = Feedback {
            capacity: Some(report(1_200_000)),
            ..receipt(start, (time, time - 15), 0.0)
        };
        rate.observe(healthy, before, sending());
        assert!((before..=before * 6 / 5).contains(&rate.current.bitrate));
    }
    assert_eq!(rate.current, requested());
    let stale = Instant::now() - Duration::from_secs(3);
    let quiet = receipt(stale, (1000, 985), 0.0);
    assert!(!quiet.timely());
}

#[test]
fn a_slowly_growing_queue_prevents_recovery_and_eventually_triggers_protection() {
    let mut rate = RateController::new(requested());
    let start = Instant::now();
    for (time, sent) in [(500, 480), (1000, 930), (1500, 1380)] {
        let healthy_loss = receipt(start, (time, sent), 0.0);
        assert!(rate.observe(healthy_loss, RATE, sending()).is_none());
    }
    let delayed = receipt(start, (2000, 1830), 0.0);
    let next = rate.observe(delayed, RATE, sending()).unwrap();
    assert_eq!((next.bitrate, next.fps), (5_400_000, 120));
}

#[test]
fn a_short_report_interval_can_stop_the_probe_without_estimating_throughput() {
    let mut rate = RateController::new(requested());
    start_probe(&mut rate);
    let start = Instant::now();
    for pair in [(500, 492), (1000, 982)] {
        rate.observe(receipt(start, pair, 0.0), rate.current.bitrate, sending());
    }
    let before = rate.current;
    assert!(rate
        .observe(receipt(start, (1200, 1146), 0.0), before.bitrate, sending())
        .is_none());
    assert!(rate.receiver.hold_recovery());
}

#[test]
fn a_probe_can_cut_on_the_first_report_after_a_rate_increase() {
    let mut rate = RateController::new(requested());
    start_probe(&mut rate);
    let start = Instant::now();
    for pair in [(500, 490), (1000, 990)] {
        rate.observe(receipt(start, pair, 0.0), rate.current.bitrate, sending());
    }
    assert!(rate.cooldown > 0);
    let cut = rate
        .observe(
            receipt(start, (1500, 1100), 0.0),
            rate.current.bitrate,
            sending(),
        )
        .unwrap();
    assert_eq!((cut.bitrate, cut.fps), (1_320_000, 120));
}

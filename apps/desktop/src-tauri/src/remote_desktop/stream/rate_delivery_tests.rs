use super::*;

fn scrolling() -> Delivery {
    Delivery {
        frames: 30,
        packets: 300,
        ..Default::default()
    }
}

fn estimate(capacity: u32) -> Feedback {
    Feedback {
        capacity: Some(report(capacity)),
        ..feedback(0.02)
    }
}

#[test]
fn active_capacity_collapse_below_the_configured_ceiling_and_gradual_recovery() {
    let mut rate = RateController::new(profile());
    for step in 1..=4 {
        // Same 2 s feedback cadence as the baseline. Local sampling runs every 500 ms.
        let reading = estimate(4_000_000);
        for offset in 0..4 {
            let sent = rate.current.bitrate.min(6_000_000);
            let observed = if offset == 3 {
                reading
            } else {
                Feedback::default()
            };
            if let Some(next) = rate.observe(observed, sent, scrolling()) {
                println!("6Mbps into 4Mbps at t={}s => {next:?}", step * 2);
            }
        }
        let expected = if step == 1 { 12_000_000 } else { 3_600_000 };
        assert_eq!(rate.current.bitrate, expected);
    }
    for second in 1..=30 {
        let previous = rate.current;
        let healthy = Feedback {
            capacity: Some(report(15_000_000)),
            ..feedback(0.)
        };
        if let Some(next) = rate.observe(healthy, previous.bitrate, scrolling()) {
            println!("restored capacity +{second}s => {next:?}");
            assert!(next.bitrate > previous.bitrate);
            assert!(next.bitrate <= previous.bitrate * 5 / 4);
            assert_eq!(second % 3, 0);
        }
    }
    assert_eq!(rate.current, profile());
}

#[test]
fn sustained_loss_protects_early_without_reusing_a_report() {
    let mut rate = RateController::new(profile());
    for seconds in (2..=12).step_by(2) {
        let reading = feedback(0.08);
        let next = rate.observe(reading, rate.current.bitrate, scrolling());
        println!("8% loss t={seconds}s => {:?}", rate.current);
        assert_eq!(next.is_some(), seconds % 4 == 0);
        for _ in 0..3 {
            assert!(rate
                .observe(reading, rate.current.bitrate, scrolling())
                .is_none());
        }
    }
    assert_eq!(rate.current.bitrate, 4_116_000);
}

#[test]
fn protects_against_ongoing_transport_waits_and_nacks_without_waiting_for_rtcp() {
    for sample in [
        Delivery {
            occupied: Duration::from_millis(460),
            ..scrolling()
        },
        Delivery {
            peak_write: Duration::from_millis(40),
            ..scrolling()
        },
        Delivery {
            peak_frame: Duration::from_millis(120),
            ..scrolling()
        },
        Delivery {
            repair_requests: 100,
            repairs: 18,
            ..scrolling()
        },
    ] {
        let mut rate = RateController::new(profile());
        assert!(rate
            .observe(Feedback::default(), 6_000_000, sample)
            .is_none());
        let cut = rate
            .observe(Feedback::default(), 6_000_000, sample)
            .unwrap();
        assert_eq!(cut.bitrate, 8_400_000);
        println!("sender pressure after {:?} => {cut:?}", 2 * SAMPLE_PERIOD);
    }
    let stale = Delivery {
        repair_requests: 200,
        ..scrolling()
    };
    let mut rate = RateController::new(profile());
    for _ in 0..10 {
        assert!(rate
            .observe(Feedback::default(), 6_000_000, stale)
            .is_none());
    }
}

#[test]
fn static_refresh_and_quiet_desktops_do_not_infer_shortage_from_estimates() {
    let mut rate = RateController::new(profile());
    let idr = Delivery {
        frames: 1,
        peak_frame: Duration::from_millis(150),
        ..scrolling()
    };
    for _ in 0..30 {
        assert!(rate.observe(estimate(200_000), 12_000_000, idr).is_none());
        assert!(rate
            .observe(estimate(200_000), 600_000, scrolling())
            .is_none());
    }
}

#[test]
fn reacts_to_rtt_growth_not_absolute_relay_rtt_or_old_route() {
    let mut rate = RateController::new(profile());
    let report_delay = |ms| Feedback {
        rtt: Some(report(Duration::from_millis(ms))),
        ..feedback(0.0)
    };
    for _ in 0..6 {
        assert!(rate
            .observe(report_delay(300), 6_000_000, scrolling())
            .is_none());
    }
    assert!(rate
        .observe(report_delay(450), 6_000_000, scrolling())
        .is_none());
    assert!(rate
        .observe(report_delay(450), 6_000_000, scrolling())
        .is_some());
    rate.reset_network();
    for _ in 0..3 {
        rate.observe(report_delay(450), 6_000_000, scrolling());
    }
    assert!(rate.current.bitrate > 8_400_000);
}

#[test]
fn same_peer_rtt_step_does_not_hold_down_a_healthy_route() {
    let mut rate = RateController::new(profile());
    let reading = |ms, loss| Feedback {
        rtt: Some(report(Duration::from_millis(ms))),
        ..feedback(loss)
    };
    for ms in [20, 180] {
        assert!(rate
            .observe(reading(ms, 0.0), 6_000_000, scrolling())
            .is_none());
    }
    let cut = rate
        .observe(reading(180, 0.0), 6_000_000, scrolling())
        .unwrap();
    assert_eq!(cut.bitrate, 8_400_000);
    for _ in 0..30 {
        rate.observe(reading(180, 0.0), 6_000_000, scrolling());
        assert!(rate.current.bitrate >= cut.bitrate);
    }
    assert_eq!(rate.current, profile());
    for _ in 0..2 {
        rate.observe(reading(350, 0.0), 6_000_000, scrolling());
    }
    assert_eq!(rate.current.bitrate, cut.bitrate);
    for _ in 0..2 {
        rate.observe(reading(350, 0.08), 6_000_000, scrolling());
    }
    assert!(rate.current.bitrate < cut.bitrate);
}

#[test]
fn two_blocked_frames_protect_even_when_throughput_has_already_collapsed() {
    let mut rate = RateController::new(profile());
    let mut blocked = Delivery {
        frames: 1,
        peak_frame: Duration::from_millis(210),
        occupied: Duration::from_millis(210),
        ..scrolling()
    };
    for _ in 0..4 {
        assert!(rate
            .observe(Feedback::default(), 500_000, blocked)
            .is_none());
    }
    blocked.frames = 2;
    blocked.occupied = Duration::from_millis(420);
    assert!(rate
        .observe(Feedback::default(), 500_000, blocked)
        .is_none());
    let reduced = rate.observe(Feedback::default(), 500_000, blocked).unwrap();
    assert_eq!(reduced.bitrate, 8_400_000);
}

#[test]
fn emergency_steps_preserve_manual_resolution_and_frame_rate_limits() {
    for fps in [1, 24, 30, 45, 144] {
        let requested = Profile {
            adaptive_resolution: false,
            adaptive_fps: false,
            fps,
            ..profile()
        };
        let mut rate = RateController::new(requested);
        for _ in 0..60 {
            rate.observe(feedback(0.2), rate.current.bitrate, scrolling());
            assert_eq!(rate.current.width, requested.width);
            assert!((fps.min(30)..=fps).contains(&rate.current.fps));
            assert!((MIN_BITRATE..=requested.bitrate).contains(&rate.current.bitrate));
        }
        for _ in 0..200 {
            rate.observe(feedback(0.0), rate.current.bitrate, scrolling());
        }
        assert_eq!(rate.current, requested);
    }
}

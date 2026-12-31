use super::*;

fn motion(rate: &mut RateController) {
    for _ in 0..3 {
        rate.startup_frame(12_000);
    }
}

fn observe(rate: &mut RateController, feedback: Feedback) -> Option<Profile> {
    rate.observe(feedback, rate.current.bitrate, sending())
}

fn pause(rate: &mut RateController, feedback: Feedback) {
    let still = Delivery::default();
    assert!(rate.observe(feedback, 0, still).is_none());
    assert_eq!(rate.observe(feedback, 0, still), Some(rate.requested));
    assert!(
        !rate.take_refresh(feedback),
        "profile already supplies an IDR"
    );
    for _ in 0..4 {
        assert!(rate.observe(feedback, 0, still).is_none());
        assert!(!rate.take_refresh(feedback));
    }
}

#[test]
fn short_scrolls_continue_from_one_confirmed_step_per_burst() {
    let mut rate = RateController::new(profile());
    let start = Instant::now();
    let mut rates = Vec::new();
    for n in 0..7 {
        let time = n * 4000;
        motion(&mut rate);
        rates.push(rate.current.bitrate);
        assert_eq!(rate.current.width, 2560);
        assert!(rate.current.fps <= rate.requested.fps);
        observe(&mut rate, receipt(start, (time + 500, time + 410), 0.0));
        observe(&mut rate, Feedback::default());
        let mut tail = receipt(start, (time + 1200, time + 980), 0.0);
        tail.progress.as_mut().unwrap().value.pending = 0;
        if n < 6 {
            pause(&mut rate, tail);
        }
    }
    println!("motion bitrates: {rates:?}");
    assert_eq!(
        rates,
        [1_800_000, 2_520_000, 3_528_000, 4_939_200, 6_914_880, 9_680_832, 12_000_000]
    );
}

#[test]
fn waiting_on_a_static_screen_does_not_validate_or_repeat_a_bandwidth_step() {
    let mut rate = RateController::new(profile());
    motion(&mut rate);
    observe(&mut rate, Feedback::default());
    pause(&mut rate, feedback(0.0));
    motion(&mut rate);
    assert_eq!(rate.current.bitrate, 1_800_000);
    let start = Instant::now();
    observe(&mut rate, receipt(start, (500, 490), 0.0));
    observe(&mut rate, receipt(start, (1000, 990), 0.0));
    pause(&mut rate, receipt(start, (1500, 1490), 0.0));
    for time in (2000..10000).step_by(500) {
        let fresh = receipt(start, (time, time - 10), 0.0);
        assert!(rate.observe(fresh, 0, Delivery::default()).is_none());
    }
    motion(&mut rate);
    assert_eq!(rate.current.bitrate, 2_520_000);
}

#[test]
fn a_static_ack_from_before_motion_cannot_erase_the_last_validated_step() {
    let mut rate = RateController::new(profile());
    let start = Instant::now();
    let stale = receipt(start - Duration::from_secs(2), (1800, 900), 0.0);
    for (burst, expected) in [1_800_000, 2_520_000, 3_528_000, 4_939_200]
        .into_iter()
        .enumerate()
    {
        motion(&mut rate);
        assert_eq!(rate.current.bitrate, expected);
        assert!(observe(&mut rate, stale).is_none());
        let time = burst as u64 * 4_000 + 1100;
        let mut rr = receipt(start, (time, time - 125), 0.0);
        rr.progress.as_mut().unwrap().value.pending = if burst == 0 { 0 } else { 7593 };
        observe(&mut rate, rr);
        pause(&mut rate, rr);
    }
}

#[test]
fn a_still_refresh_must_drain_before_a_confirmed_motion_step_is_reused() {
    for (drain, expected) in [(false, 1_800_000), (true, 2_520_000)] {
        let mut rate = RateController::new(profile());
        let start = Instant::now();
        motion(&mut rate);
        observe(&mut rate, Feedback::default());
        let mut tail = receipt(start, (1100, 965), 0.0);
        tail.progress.as_mut().unwrap().value.pending = 2604;
        let still = Delivery::default();
        assert!(rate.observe(tail, 0, still).is_none());
        assert_eq!(rate.observe(tail, 0, still), Some(profile()));
        let mut late = receipt(start, (2100, 1000), 0.0);
        late.progress.as_mut().unwrap().value.pending = 240_000;
        let idr = Delivery {
            frames: 1,
            ..sending()
        };
        rate.observe(late, 4_000_000, idr);
        assert!(rate.receiver.hold_recovery());
        if drain {
            let mut ack = receipt(start, (3100, 2180), 0.0);
            ack.progress.as_mut().unwrap().value.pending = 0;
            rate.observe(ack, 0, still);
        }
        motion(&mut rate);
        assert_eq!(rate.current.bitrate, expected);
    }
}

#[test]
fn a_path_change_or_new_pressure_cancels_resume_credit() {
    for switch in [false, true] {
        let mut rate = RateController::new(profile());
        motion(&mut rate);
        let start = Instant::now();
        observe(&mut rate, receipt(start, (500, 490), 0.0));
        observe(&mut rate, receipt(start, (1000, 990), 0.0));
        pause(&mut rate, Feedback::default());
        if switch {
            rate.reset_network();
        } else {
            rate.observe(feedback(0.08), 0, Delivery::default());
        }
        motion(&mut rate);
        assert_eq!(rate.current.bitrate, 1_800_000);
    }
}

#[test]
fn auto_quality_ramps_on_stable_relay_delay_but_stops_for_growing_delay() {
    let mut rate = RateController::new(profile());
    motion(&mut rate);
    let start = Instant::now();
    let cold = rate.current;
    assert_eq!((cold.fps, cold.bitrate, cold.width), (30, 1_800_000, 2560));
    for (i, lag) in [90, 103, 98, 107, 95, 101, 99].into_iter().enumerate() {
        let time = 500 + i as u64 * 1000;
        let before = rate.current;
        observe(&mut rate, receipt(start, (time, time - lag), 0.0));
        assert!((before.bitrate..=before.bitrate * 7 / 5).contains(&rate.current.bitrate));
        assert!((before.fps..=60).contains(&rate.current.fps));
        assert_eq!(rate.current.width, cold.width);
    }
    assert_eq!(rate.current, profile());
    let rising = receipt(start, (7500, 7320), 0.0);
    assert!(observe(&mut rate, rising).is_none());
    assert!(rate.receiver.hold_recovery());
    let queued = receipt(start, (8500, 7960), 0.0);
    assert!(observe(&mut rate, queued).unwrap().bitrate < profile().bitrate);
}

#[test]
fn a_drained_burst_slows_the_next_probe_without_permanently_capping_the_path() {
    let mut rate = RateController::new(profile());
    motion(&mut rate);
    let start = Instant::now();
    observe(&mut rate, receipt(start, (500, 400), 0.0));
    observe(&mut rate, receipt(start, (1500, 1400), 0.0));
    let before = rate.current;
    assert!(observe(&mut rate, receipt(start, (2500, 2300), 0.0)).is_none());
    let next = observe(&mut rate, receipt(start, (3500, 3400), 0.0)).unwrap();
    assert_eq!(next.bitrate, before.bitrate * 11 / 10);
    for time in (4500..=11500).step_by(1000) {
        observe(&mut rate, receipt(start, (time, time - 100), 0.0));
    }
    let before = rate.current;
    let next = observe(&mut rate, receipt(start, (12500, 12400), 0.0)).unwrap();
    assert_eq!(next.bitrate, before.bitrate * 7 / 5);
}

#[test]
fn a_nearly_full_link_waits_before_another_keyframe_burst_then_retries_cautiously() {
    let mut rate = RateController::new(profile());
    motion(&mut rate);
    let start = Instant::now();
    let mut sample = |time: u64, lag: u64| {
        let mut rr = receipt(start, (time, time - lag), 0.0);
        // At 2 Mbps the 1.8 Mbps probe has little space for another large IDR.
        rr.progress.as_mut().unwrap().value.bytes = time * 250;
        observe(&mut rate, rr)
    };
    assert!(sample(500, 110).is_none());
    assert!(sample(1500, 205).is_none());
    for time in (2500..8500).step_by(1000) {
        assert!(sample(time, 115).is_none());
    }
    assert_eq!(sample(8500, 115).unwrap().bitrate, 1_980_000);
}

#[test]
fn growing_unacknowledged_bytes_corroborate_a_smaller_delay_spike() {
    for (added, cautious) in [(1_000, false), (48_000, true)] {
        let mut receiver = RateController::new(profile()).receiver;
        let start = Instant::now();
        let first = receipt(start, (1000, 866), 0.0).progress.unwrap();
        let mut next = receipt(start, (2000, 1798), 0.0).progress.unwrap();
        next.value.pending = first.value.pending + added;
        receiver.limit(first, 0.0);
        receiver.limit(next, 0.0);
        assert_eq!(receiver.recent_queue(next.received_at), cautious);
    }
}

#[test]
fn only_stable_video_can_probe_through_light_loss_and_only_in_small_steps() {
    let mut rate = RateController::new(profile());
    motion(&mut rate);
    let start = Instant::now();
    for time in (500..=24000).step_by(1000) {
        let before = rate.current.bitrate;
        let report = receipt(start, (time, time - 100), 3.0 / 256.0);
        observe(&mut rate, report);
        assert!((before..=before * 11 / 10).contains(&rate.current.bitrate));
        assert!(observe(&mut rate, report).is_none());
    }
    assert_eq!(rate.current, profile());
    for loss in [0.012, 0.04] {
        let mut rate = RateController::new(profile());
        motion(&mut rate);
        for time in (500..=6000).step_by(500) {
            let report = receipt(start, (time, time - 100), loss);
            let delivery = Delivery {
                repairs: if loss < 0.02 { 14 } else { 0 },
                ..sending()
            };
            assert!(rate
                .observe(report, rate.current.bitrate, delivery)
                .is_none());
        }
        assert_eq!(rate.current.bitrate, 1_800_000);
    }
}

#[test]
fn still_refresh_is_single_shot_and_requires_healthy_motion() {
    for loss in [0.0, 0.1] {
        let mut rate = RateController::new(profile());
        let rr = receipt(Instant::now(), (500, 460), loss);
        observe(&mut rate, rr);
        for window in 1..12 {
            rate.observe(rr, 0, Delivery::default());
            assert_eq!(rate.take_refresh(rr), window == 2 && loss == 0.0);
            assert!(!rate.take_refresh(rr));
        }
    }
}

#[test]
fn a_profile_change_is_already_a_refresh_until_motion_resumes() {
    let mut rate = RateController::new(profile());
    let rr = receipt(Instant::now(), (500, 490), 0.0);
    observe(&mut rate, rr);
    let lowered = Profile {
        fps: 30,
        bitrate: 6_000_000,
        ..profile()
    };
    rate.change(lowered);
    for _ in 0..4 {
        rate.observe(rr, 0, Delivery::default());
        assert!(!rate.take_refresh(rr));
    }
    assert_eq!(rate.reset_network(), Some(profile()));
    motion(&mut rate);
    assert_eq!(rate.current.bitrate, 1_800_000);
}

#[test]
fn automatic_motion_preserves_full_width_under_repeated_bandwidth_cuts() {
    let mut rate = RateController::new(profile());
    motion(&mut rate);
    let start = Instant::now();
    observe(&mut rate, receipt(start, (500, 490), 0.0));
    let cut = observe(&mut rate, receipt(start, (1000, 590), 0.0)).unwrap();
    assert_eq!((cut.width, cut.fps, cut.bitrate), (2560, 20, 1_200_000));
}

#[test]
fn moderate_uplink_cuts_keep_thirty_fps_before_bigger_refresh_frames_are_needed() {
    let mut rate = RateController::new(profile());
    rate.change(Profile {
        fps: 30,
        bitrate: 3_880_800,
        ..profile()
    });
    let cut = rate.lower(2_750_000, true).unwrap();
    assert_eq!((cut.width, cut.fps, cut.bitrate), (2560, 30, 2_750_000));
    let cut = rate.lower(1_800_000, true).unwrap();
    assert_eq!((cut.width, cut.fps, cut.bitrate), (2560, 20, 1_800_000));
}

#[test]
fn a_failed_bitrate_increase_at_twenty_fps_preserves_pixels_until_the_budget_is_exhausted() {
    let mut rate = RateController::new(profile());
    rate.change(Profile {
        fps: 20,
        bitrate: 3_350_000,
        ..profile()
    });
    let cut = rate.lower(2_700_000, true).unwrap();
    assert_eq!((cut.width, cut.fps, cut.bitrate), (2560, 20, 2_700_000));
    let cut = rate.lower(1_200_000, true).unwrap();
    assert_eq!((cut.width, cut.fps, cut.bitrate), (1920, 20, 1_200_000));
}

#[test]
fn a_nack_burst_prevents_growth_even_when_the_last_sequence_looks_timely() {
    let mut rate = RateController::new(profile());
    motion(&mut rate);
    let start = Instant::now();
    for time in (500..3000).step_by(500) {
        let rr = receipt(start, (time, time - 10), 0.0);
        let requests = Delivery {
            new_requests: NACK_BURST,
            ..sending()
        };
        assert!(rate.observe(rr, 1_800_000, requests).is_none());
    }
}

#[test]
fn full_rate_survives_a_short_pause_but_expires_after_prolonged_idle() {
    let mut rate = RateController::new(profile());
    motion(&mut rate);
    let start = Instant::now();
    for time in (500..=4000).step_by(500) {
        observe(&mut rate, receipt(start, (time, time - 15), 0.0));
    }
    assert_eq!(rate.current, profile());
    for _ in 0..6 {
        rate.observe(Feedback::default(), 0, Delivery::default());
    }
    motion(&mut rate);
    assert_eq!(rate.current, profile());
    for _ in 0..31 {
        rate.observe(Feedback::default(), 0, Delivery::default());
    }
    motion(&mut rate);
    assert_eq!(rate.current.bitrate, 1_800_000);
}

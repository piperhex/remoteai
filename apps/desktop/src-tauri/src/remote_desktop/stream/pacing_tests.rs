use super::*;
use repair::Action::{Original, Retry, Suppress};
use std::sync::atomic::{AtomicU64, Ordering};

const RATE: u32 = 12_000_000;

#[test]
fn warm_up_bypasses_delays_and_promotion_restores_active_pacing() {
    let pacer = Pacer::default();
    let now = Instant::now();
    pacer.prepare_probe(RATE);
    for _ in 0..125 {
        assert_eq!(pacer.0.lock().unwrap().schedule.next(MTU, now), Slot::Send);
    }
    pacer.set_rate(RATE, 125 * MTU);
    let mut state = pacer.0.lock().unwrap();
    let delayed = (0..125).any(|_| matches!(state.schedule.next(MTU, now), Slot::Sleep(_)));
    assert!(delayed);
}

#[test]
fn large_frames_spread_without_reserving_the_next_frame() {
    for bytes in [40_000, 150_000, 2 * 1024 * 1024] {
        let mut schedule = Schedule::new(RATE, bytes);
        let mut cumulative = Duration::ZERO;
        let begin = Instant::now();
        let mut burst = 0;
        let mut peak = 0;
        for _ in 0..bytes.div_ceil(MTU) {
            if let Slot::Sleep(deadline) = schedule.next(MTU, begin + cumulative) {
                cumulative = deadline.duration_since(begin);
                burst = 0;
            }
            burst += 1;
            peak = peak.max(burst);
        }
        println!(
            "frame={bytes} unpaced={} paced_peak={peak} span={cumulative:?}",
            bytes.div_ceil(MTU)
        );
        assert!(peak <= schedule.group_bytes.max(FIRST_BURST).div_ceil(MTU));
        assert!(!cumulative.is_zero());
        assert!(cumulative.as_micros() <= u128::from(PACING_WINDOW_US));
    }
    let mut tiny = Schedule::new(200_000, MTU);
    assert_eq!(tiny.next(MTU, Instant::now()), Slot::Send);
    let now = Instant::now();
    let mut normal = Schedule::new(RATE, 25_000);
    for _ in 0..21 {
        assert!(!matches!(normal.next(MTU, now), Slot::Sleep(_)));
    }
}

#[test]
fn repeated_nacks_expire_and_cannot_consume_next_frame_budget() {
    let mut repairs = repair::History::default();
    let now = Instant::now();
    let later = |ms| now + Duration::from_millis(ms);
    for seq in [65534, 65535, 0, 1] {
        assert_eq!(repairs.classify(seq, now, RATE, MTU), Original);
    }
    assert_eq!(repairs.classify(65535, later(50), RATE, MTU), Retry);
    assert_eq!(repairs.classify(65535, later(70), RATE, MTU), Suppress);
    assert_eq!(repairs.classify(65535, later(150), RATE, MTU), Retry);
    assert_eq!(repairs.classify(65535, later(250), RATE, MTU), Retry);
    assert_eq!(repairs.classify(65535, later(350), RATE, MTU), Suppress);
    assert_eq!(repairs.classify(0, later(700), RATE, MTU), Suppress);
    assert_eq!(repairs.take_new_requests(), 2);
    assert_eq!(repairs.classify(0, later(701), RATE, MTU), Suppress);
    assert_eq!(repairs.take_new_requests(), 0);
    assert_eq!(repairs.classify(2, later(701), RATE, MTU), Original);
}

#[test]
fn reported_position_counts_original_bytes_only_and_expires_across_sequence_wrap() {
    let mut repairs = repair::History::default();
    let now = Instant::now();
    for sequence in [65534, 65535, 0, 1] {
        assert_eq!(repairs.classify(sequence, now, RATE, MTU), Original);
    }
    assert_eq!(repairs.classify(65535, now, RATE, MTU), Retry);
    let before = repairs.progress(65535).unwrap();
    assert_eq!(before.sent, now);
    assert_eq!((before.bytes, before.pending), (2400, 2400));
    let after = repairs.progress(0).unwrap();
    assert_eq!((after.bytes, after.pending), (3600, 1200));
    assert!(repairs.progress(2).is_none());
    for sequence in 2..=8192 {
        repairs.classify(sequence, now, RATE, MTU);
    }
    assert!(repairs.progress(0).is_none());
}

#[test]
fn repeated_bursts_share_one_repair_budget_and_keep_original_order() {
    let mut repairs = repair::History::default();
    let now = Instant::now();
    for seq in 0..200 {
        assert_eq!(repairs.classify(seq, now, RATE, MTU), Original);
    }
    let retried = (0..200)
        .filter(|&seq| repairs.classify(seq, now, RATE, MTU) == Retry)
        .count();
    assert_eq!(retried, 10);
    assert_eq!(repairs.take_new_requests(), 200);
    assert_eq!(repairs.classify(200, now, RATE, MTU), Original);
    let later = now + Duration::from_millis(4);
    assert_eq!(repairs.classify(99, later, RATE, MTU), Retry);
    assert_eq!(repairs.classify(98, later, RATE, MTU), Suppress);
}

#[derive(Default)]
struct Counter(AtomicU64);

#[async_trait]
impl RTPWriter for Counter {
    async fn write(&self, packet: &Packet, _: &Attributes) -> Result<usize, Error> {
        self.0.fetch_add(1, Ordering::Relaxed);
        Ok(packet.payload.len())
    }
}

#[tokio::test]
async fn only_video_waits_and_retransmissions_share_the_writer() {
    let pacer = Pacer::default();
    let counter = Arc::new(Counter::default());
    let track = |mime: &str| StreamInfo {
        mime_type: mime.into(),
        ..Default::default()
    };
    let audio: Writer = counter.clone();
    let unchanged = pacer
        .bind_local_stream(&track("audio/opus"), audio.clone())
        .await;
    assert!(Arc::ptr_eq(&audio, &unchanged));
    let writer = pacer
        .bind_local_stream(&track("video/H264"), counter.clone())
        .await;
    pacer.set_rate(RATE, 100 * MTU);
    let mut packet = Packet {
        payload: vec![1; MTU - 12].into(),
        ..Default::default()
    };
    let attrs = Attributes::new();
    let start = Instant::now();
    for seq in 0..100 {
        packet.header.sequence_number = seq;
        packet.header.marker = seq == 99;
        writer.write(&packet, &attrs).await.unwrap();
    }
    assert!(start.elapsed() >= Duration::from_millis(15));
    writer.write(&packet, &attrs).await.unwrap();
    writer.write(&packet, &attrs).await.unwrap();
    assert_eq!(counter.0.load(Ordering::Relaxed), 101);
    let progress = pacer.progress(99).unwrap();
    assert_eq!(progress.started, pacer.progress(0).unwrap().sent);
    assert_eq!((progress.bytes, progress.pending), (100 * MTU as u64, 0));
    let sample = pacer.take_sample();
    assert_eq!(sample.bytes, 100 * (MTU - 12) as u64);
    assert_eq!(sample.min_target_bps, Some(RATE));
    assert_eq!(sample.new_requests, 1);
    assert_eq!(
        (sample.packets, sample.repair_requests, sample.repairs),
        (100, 2, 1)
    );
    assert_eq!(pacer.take_sample().packets, 0);
    println!("paced 100 RTP packets: {sample:?}");
}

#[test]
fn sender_rates_include_a_short_dip_but_exclude_headers_and_retries() {
    let mut report = Delivery::default();
    for target in [12_000_000, 1_800_000, 2_520_000, 12_000_000] {
        report.merge(Delivery {
            bytes: 125_000,
            min_target_bps: Some(target),
            ..Default::default()
        });
    }
    assert_eq!(report.min_target_bps, Some(1_800_000));
    assert_eq!(report.bitrate(Duration::from_secs(2)), 2_000_000);
    assert_eq!(Delivery::default().bitrate(Duration::ZERO), 0);
}

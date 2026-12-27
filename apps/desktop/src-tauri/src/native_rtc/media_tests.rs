use super::*;
use bytes::Bytes;
#[path = "media_loopback.rs"]
mod loopback;
use webrtc::rtp::{
    codecs::{h264::H264Payloader, h265::HevcPayloader},
    header::Header,
    packet::Packet,
    packetizer::Payloader,
};

const CLOCK_RATE: u32 = 90_000;
const PAYLOAD_MTU: usize = 1188;
const LARGE_FRAME_BYTES: usize = 256 * 1024;

fn frame(hevc: bool, keyframe: bool, size: usize) -> Bytes {
    let mut bytes = vec![0, 0, 0, 1];
    if hevc {
        bytes.extend_from_slice(&[if keyframe { 19 << 1 } else { 1 << 1 }, 1]);
    } else {
        bytes.push(if keyframe { 0x65 } else { 0x41 });
    }
    bytes.push(0x80); // Start of the first slice in this picture.
    bytes.resize(size, 0x55);
    bytes.into()
}

fn packets(hevc: bool, data: &Bytes, timestamp: u32, sequence: &mut u16) -> Vec<Packet> {
    let payloads = if hevc {
        HevcPayloader::default().payload(PAYLOAD_MTU, data).unwrap()
    } else {
        H264Payloader::default().payload(PAYLOAD_MTU, data).unwrap()
    };
    let count = payloads.len();
    payloads
        .into_iter()
        .enumerate()
        .map(|(index, payload)| {
            let packet = Packet {
                header: Header {
                    version: 2,
                    sequence_number: *sequence,
                    timestamp,
                    marker: index + 1 == count,
                    ..Default::default()
                },
                payload,
            };
            *sequence = sequence.wrapping_add(1);
            packet
        })
        .collect()
}

fn push<D: VideoPayload>(
    builder: &mut Assembler<D>,
    packets: Vec<Packet>,
    now: Instant,
) -> Vec<Assembly> {
    let mut samples = Vec::new();
    for packet in packets {
        samples.extend(builder.push(packet, now));
        while let Some(event) = builder.pop(now) {
            samples.push(event);
        }
    }
    samples
}

fn expect_frame(event: &Assembly, expected: &Bytes) {
    let Assembly::Complete { data, .. } = event else {
        panic!("unexpected loss")
    };
    assert_eq!(data.len(), expected.len());
    assert_eq!(data, expected);
}

fn large_keyframe<D: VideoPayload>(hevc: bool, size: usize, reordered: bool) {
    let mut builder = Assembler::<D>::default();
    let mut sequence = u16::MAX - 10;
    let expected = frame(hevc, true, size);
    let mut encoded = packets(hevc, &expected, 9000, &mut sequence);
    assert!(encoded.len() > 64);
    if reordered {
        for pair in encoded.as_chunks_mut::<2>().0 {
            pair.swap(0, 1);
        }
        // A duplicate is not an extra packet or a false gap.
        encoded.insert(3, encoded[2].clone());
    }
    let now = Instant::now();
    let samples = push(&mut builder, encoded, now);
    assert_eq!(samples.len(), 1);
    expect_frame(&samples[0], &expected);
    assert!(builder.deadline().is_none());
    assert!(is_keyframe(
        if hevc { "video/H265" } else { "video/H264" },
        &expected
    ));
}

#[test]
fn assembles_large_h264_desktop_keyframes() {
    large_keyframe::<H264Packet>(false, LARGE_FRAME_BYTES, false);
    large_keyframe::<H264Packet>(false, MAX_BINARY_BYTES, true);
}

#[test]
fn assembles_large_hevc_desktop_keyframes() {
    large_keyframe::<Hevc>(true, LARGE_FRAME_BYTES, false);
    large_keyframe::<Hevc>(true, MAX_BINARY_BYTES, true);
}

fn immediate<D: VideoPayload>(hevc: bool) {
    let mut builder = Assembler::<D>::default();
    let mut sequence = u16::MAX - 1;
    let now = Instant::now();
    let key = frame(hevc, true, 1024);
    let delta = frame(hevc, false, 3200);
    let first = push(
        &mut builder,
        packets(hevc, &key, u32::MAX - 1000, &mut sequence),
        now,
    );
    expect_frame(&first[0], &key);
    let mut update = packets(hevc, &delta, 499, &mut sequence);
    let mut next = packets(hevc, &key, 1999, &mut sequence);
    let repair = update.remove(1);
    update.append(&mut next);
    assert!(push(&mut builder, update, now).is_empty());
    let repaired = push(
        &mut builder,
        vec![repair.clone()],
        now + Duration::from_millis(75),
    );
    assert_eq!(repaired.len(), 2);
    expect_frame(&repaired[0], &delta);
    expect_frame(&repaired[1], &key);
    assert!(push(&mut builder, vec![repair], now + Duration::from_millis(95)).is_empty());
    let idle = now + Duration::from_secs(2);
    let final_update = push(
        &mut builder,
        packets(hevc, &delta, 181999, &mut sequence),
        idle,
    );
    expect_frame(&final_update[0], &delta);
    assert!(builder.deadline().is_none());
    assert!(builder.pop(idle + Duration::from_secs(2)).is_none());
}

#[test]
fn repaired_gaps_drain_in_sequence_and_idle_update_needs_no_next_packet() {
    immediate::<H264Packet>(false);
    immediate::<Hevc>(true);
}

#[test]
fn buffered_damaged_frames_share_their_original_arrival_deadlines() {
    let mut builder = Assembler::<H264Packet>::default();
    let mut sequence = 1;
    let now = Instant::now();
    let expected = frame(false, true, 3200);
    for index in 0..8 {
        let mut damaged = packets(false, &expected, 1000 + index * 3000, &mut sequence);
        damaged.remove(1);
        let at = now + Duration::from_millis(u64::from(index) * 10);
        assert!(push(&mut builder, damaged, at).is_empty());
    }
    let expired = now + MAX_REORDER_DELAY + Duration::from_millis(70);
    for _ in 0..8 {
        assert!(matches!(builder.pop(expired), Some(Assembly::Lost)));
    }
    assert!(builder.deadline().is_none());
    let replacement = packets(false, &expected, 25000, &mut sequence);
    expect_frame(&push(&mut builder, replacement, expired)[0], &expected);
}

#[test]
fn relay_repair_can_cross_one_hundred_ms_without_delaying_complete_frames() {
    let mut builder = Assembler::<Hevc>::default();
    builder.set_relay(true);
    let mut sequence = u16::MAX;
    let now = Instant::now();
    let expected = frame(true, true, 3200);
    let mut damaged = packets(true, &expected, 1000, &mut sequence);
    let repair = damaged.remove(1);
    assert!(push(&mut builder, damaged, now).is_empty());
    assert!(builder.pop(now + MAX_REORDER_DELAY).is_none());
    let at = now + Duration::from_millis(135);
    expect_frame(&push(&mut builder, vec![repair], at)[0], &expected);
    let next = packets(true, &expected, 4000, &mut sequence);
    expect_frame(&push(&mut builder, next, at)[0], &expected);
    assert!(builder.deadline().is_none());
    builder.set_relay(false);
    let mut damaged = packets(true, &expected, 7000, &mut sequence);
    damaged.remove(1);
    assert!(push(&mut builder, damaged, at).is_empty());
    assert!(matches!(
        builder.pop(at + MAX_REORDER_DELAY),
        Some(Assembly::Lost)
    ));
}

fn loss<D: VideoPayload>(hevc: bool) {
    let mut builder = Assembler::<D>::default();
    let mut sequence = 1;
    let now = Instant::now();
    let expected = frame(hevc, true, LARGE_FRAME_BYTES);
    let mut damaged = packets(hevc, &expected, 9000, &mut sequence);
    let late = damaged.remove(10);
    assert!(push(&mut builder, damaged, now).is_empty());
    let replacement = packets(hevc, &expected, 15000, &mut sequence);
    assert!(push(&mut builder, replacement, now + Duration::from_millis(65)).is_empty());
    assert!(builder.pop(now + Duration::from_millis(99)).is_none());
    assert!(matches!(
        builder.pop(now + MAX_REORDER_DELAY),
        Some(Assembly::Lost)
    ));
    expect_frame(&builder.pop(now + MAX_REORDER_DELAY).unwrap(), &expected);
    assert!(push(&mut builder, vec![late], now + Duration::from_secs(2)).is_empty());
}

#[test]
fn incomplete_keyframe_expires_and_later_keyframe_recovers() {
    loss::<H264Packet>(false);
    loss::<Hevc>(true);
}

fn whole_frame_gap<D: VideoPayload>(hevc: bool) {
    let mut now = Instant::now();
    let mut builder = Assembler::<D>::default();
    let mut seq = u16::MAX - 3;
    let expected = frame(hevc, true, 2700);
    let first = packets(hevc, &expected, 100, &mut seq);
    expect_frame(&push(&mut builder, first, now)[0], &expected);
    seq = seq.wrapping_add(5);
    let mut replacement = packets(hevc, &expected, 3000, &mut seq);
    replacement.reverse();
    assert!(push(&mut builder, replacement, now).is_empty());
    now += MAX_REORDER_DELAY;
    let restored = builder.pop(now).unwrap();
    assert!(matches!(restored, Assembly::Complete { skipped: true, .. }));
    expect_frame(&restored, &expected);
    // Missing packets might instead have been the start of this same picture.
    let mut second_slice = expected.to_vec();
    second_slice[if hevc { 6 } else { 5 }] = 0x40;
    seq += 1;
    let partial = packets(hevc, &second_slice.into(), 6000, &mut seq);
    assert!(push(&mut builder, partial, now).is_empty());
    assert!(matches!(
        builder.pop(now + MAX_REORDER_DELAY),
        Some(Assembly::Lost)
    ));
}

#[test]
fn whole_frame_gap_recovers_only_with_an_independent_first_slice() {
    whole_frame_gap::<H264Packet>(false);
    whole_frame_gap::<Hevc>(true);
}

fn startup_reordering<D: VideoPayload>(hevc: bool, size: usize) {
    let now = Instant::now();
    let mut builder = Assembler::<D>::default();
    let mut seq = u16::MAX;
    let first = frame(hevc, true, 120);
    let mut second = frame(hevc, true, size).to_vec();
    second[if hevc { 6 } else { 5 }] = 0x40;
    let second = Bytes::from(second);
    let mut head = packets(hevc, &first, 9000, &mut seq);
    head.last_mut().unwrap().header.marker = false;
    let tail = packets(hevc, &second, 9000, &mut seq);
    assert!(push(&mut builder, tail.clone(), now).is_empty());
    assert!(builder.pop(now + Duration::from_millis(20)).is_none());
    let repaired = push(&mut builder, head, now + Duration::from_millis(50));
    assert_eq!(repaired.len(), 1);
    expect_frame(&repaired[0], &[first, second].concat().into());
    assert!(builder.deadline().is_none());

    let mut missing = Assembler::<D>::default();
    assert!(push(&mut missing, tail, now).is_empty());
    assert!(matches!(
        missing.pop(now + MAX_REORDER_DELAY),
        Some(Assembly::Lost)
    ));
    assert!(missing.deadline().is_none());
}

#[test]
fn initial_later_slice_waits_for_the_first_slice_or_expires() {
    for size in [32, 2700] {
        startup_reordering::<H264Packet>(false, size);
        startup_reordering::<Hevc>(true, size);
    }
}

#[test]
fn missing_marker_and_late_tail_do_not_consume_replacement_keyframe() {
    let now = Instant::now();
    let mut builder = Assembler::<Hevc>::default();
    let expected = frame(true, true, 6500);
    let mut seq = u16::MAX - 4;
    let mut partial = packets(true, &expected, 100, &mut seq);
    let late = partial.pop().unwrap();
    assert!(push(&mut builder, partial, now).is_empty());
    let after = now + MAX_REORDER_DELAY;
    assert!(matches!(builder.pop(after), Some(Assembly::Lost)));
    assert!(push(&mut builder, vec![late], after).is_empty());
    let replacement = packets(true, &expected, 200, &mut seq);
    let results = push(&mut builder, replacement, after);
    expect_frame(&results[0], &expected);
    let mut malformed = packets(true, &expected, 300, &mut seq);
    malformed.last_mut().unwrap().header.marker = false;
    malformed.extend(packets(true, &expected, 400, &mut seq));
    let results = push(&mut builder, malformed, after);
    assert!(matches!(results[0], Assembly::Lost));
    expect_frame(&results[1], &expected);
}

#[test]
fn overflow_discards_the_whole_access_unit_and_recovers() {
    let now = Instant::now();
    let mut builder = Assembler::<H264Packet>::default();
    let mut seq = 1;
    let oversized = frame(false, true, MAX_BINARY_BYTES + PAYLOAD_MTU * 10);
    let mut input = packets(false, &oversized, 3000, &mut seq);
    let expected = frame(false, true, 2048);
    input.extend(packets(false, &expected, 6000, &mut seq));
    let result = push(&mut builder, input, now);
    assert!(matches!(
        &result[..],
        [Assembly::Lost, Assembly::Complete { .. }]
    ));
    expect_frame(&result[1], &expected);
}

#[test]
fn malformed_fragments_and_truncated_stap_are_not_exposed_to_the_decoder() {
    let now = Instant::now();
    let mut builder = Assembler::<H264Packet>::default();
    let data = frame(false, true, 6500);
    let mut seq = 9;
    let mut encoded = packets(false, &data, 100, &mut seq);
    encoded.last_mut().unwrap().payload = Bytes::from_static(&[0x7c, 5, 1]);
    let mut stap = packets(false, &frame(false, true, 6), 200, &mut seq);
    stap[0].payload = Bytes::from_static(&[0x78, 0, 1, 0x67, 0]);
    encoded.extend(stap);
    encoded.extend(packets(false, &data, 300, &mut seq));
    let samples = push(&mut builder, encoded, now);
    assert!(matches!(
        &samples[..],
        [Assembly::Lost, Assembly::Lost, Assembly::Complete { .. }]
    ));
    expect_frame(&samples[2], &data);
}

#[test]
fn sustained_progress_does_not_time_out_a_paced_keyframe() {
    let mut builder = Assembler::<Hevc>::default();
    let expected = frame(true, true, LARGE_FRAME_BYTES);
    let mut now = Instant::now();
    let mut results = Vec::new();
    for packet in packets(true, &expected, 3000, &mut 1) {
        now += Duration::from_millis(3);
        results.extend(push(&mut builder, vec![packet], now));
    }
    assert_eq!(results.len(), 1);
    expect_frame(&results[0], &expected);
}

#[test]
fn padding_does_not_consume_video_or_request_a_keyframe() {
    let now = Instant::now();
    let mut builder = Assembler::<H264Packet>::default();
    let expected = frame(false, true, 6500);
    let mut seq = 123;
    let mut input = packets(false, &expected, 3000, &mut seq);
    let mut padding = input[0].clone();
    padding.header.sequence_number = seq;
    padding.payload = Bytes::new();
    seq += 1;
    input.push(padding);
    input.extend(packets(false, &expected, 6000, &mut seq));
    let results = push(&mut builder, input, now);
    assert_eq!(results.len(), 2);
    expect_frame(&results[0], &expected);
    expect_frame(&results[1], &expected);
    assert!(builder.deadline().is_none());
}

#[test]
fn audio_loss_excludes_padding_and_never_requests_video() {
    let media = Media::default();
    media.audio_sample(&webrtc::media::Sample {
        prev_dropped_packets: 5,
        prev_padding_packets: 2,
        ..Default::default()
    });
    let stats = media.stats();
    assert_eq!(stats["audioLossPackets"], 3);
    assert_eq!(stats["videoPliSent"], 0);
    assert_eq!(stats["videoPliSuppressed"], 0);
}

#[test]
fn presentation_clock_extends_rtp_timestamps_past_wrap() {
    let mut clock = Clock::default();
    assert_eq!(clock.timestamp(u32::MAX - 44999, CLOCK_RATE), 0);
    assert_eq!(clock.timestamp(45000, CLOCK_RATE), 1_000_000);
    let last = clock.timestamp(u32::MAX - 44999, CLOCK_RATE);
    assert_eq!(clock.timestamp(45000, CLOCK_RATE), last + 1_000_000);
}

fn compare_idle<D: VideoPayload>(hevc: bool) {
    let mut old = SampleBuilder::new(MAX_BUFFERED_PACKETS, D::default(), CLOCK_RATE)
        .with_max_time_delay(MAX_REORDER_DELAY);
    let mut new = Assembler::<D>::default();
    let mut seq = 1;
    let mut feed = |legacy: &mut SampleBuilder<D>, timestamp, keyframe| {
        let input = packets(hevc, &frame(hevc, keyframe, 28_000), timestamp, &mut seq);
        for packet in input.iter().cloned() {
            legacy.push(packet);
        }
        input
    };
    let first = feed(&mut old, 9000, true);
    assert!(old.pop().is_none());
    assert_eq!(push(&mut new, first, Instant::now()).len(), 1);
    let last = feed(&mut old, 10500, false);
    assert_eq!(old.pop().unwrap().packet_timestamp, 9000);
    assert!(old.pop().is_none());
    let start = Instant::now();
    assert!(matches!(
        push(&mut new, last, start)[..],
        [Assembly::Complete {
            timestamp: 10500,
            ..
        }]
    ));
    let elapsed = start.elapsed();
    std::thread::sleep(Duration::from_secs(2));
    assert!(old.pop().is_none());
    feed(&mut old, 190500, false);
    assert_eq!(old.pop().unwrap().packet_timestamp, 10500);
    eprintln!(
        "hevc={hevc} idle=2s legacy={:?} marker={elapsed:?}",
        start.elapsed()
    );
}

#[test]
#[ignore = "component benchmark using wall-clock idle gaps"]
fn compare_last_change_after_idle() {
    compare_idle::<H264Packet>(false);
    compare_idle::<Hevc>(true);
}

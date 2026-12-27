//! RTP reordering, depacketization, loss recovery and RTCP remain outside the WebView.
use super::{hevc::Hevc, model::*, peer::Peer};
use bytes::Bytes;
use recovery::Recovery;
use std::{
    collections::{HashMap, HashSet},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering::Relaxed},
        Arc, Weak,
    },
    time::Duration,
};
use tokio::{sync::Mutex, time::Instant};
use video_assembly::{Assembler, Assembly, VideoPayload};
use webrtc::{
    media::io::sample_builder::SampleBuilder,
    rtp::codecs::{h264::H264Packet, opus::OpusPacket, vp8::Vp8Packet},
    rtp_transceiver::rtp_codec::RTCRtpCodecCapability,
    track::track_remote::TrackRemote,
};

#[path = "media_recovery.rs"]
mod recovery;
#[cfg(test)]
#[path = "media_tests.rs"]
mod tests;
#[path = "video_assembly.rs"]
mod video_assembly;

const MAX_BUFFERED_PACKETS: u16 = 4096;
const MAX_REORDER_DELAY: Duration = Duration::from_millis(100);

#[derive(Default)]
pub(super) struct Media {
    relay: AtomicBool,
    tracks: Mutex<HashSet<u32>>,
    video: Mutex<HashMap<u32, Recovery>>,
    video_packets: AtomicU64,
    video_bytes: AtomicU64,
    video_frames: AtomicU64,
    assembly_drops: AtomicU64,
    max_assembly_ms: AtomicU64,
    keyframes: AtomicU64,
    pli_sent: AtomicU64,
    pli_suppressed: AtomicU64,
    audio_loss: AtomicU64,
}

impl Media {
    pub(super) fn stats(&self) -> serde_json::Value {
        serde_json::json!({
            "videoPacketsReceived": self.video_packets.load(Relaxed),
            "videoBytesReceived": self.video_bytes.load(Relaxed),
            "videoFramesAssembled": self.video_frames.load(Relaxed),
            "videoAssemblyDrops": self.assembly_drops.load(Relaxed),
            "videoAssemblyMaxMs": self.max_assembly_ms.load(Relaxed),
            "videoKeyframesReceived": self.keyframes.load(Relaxed),
            "videoPliSent": self.pli_sent.load(Relaxed),
            "videoPliSuppressed": self.pli_suppressed.load(Relaxed),
            "audioLossPackets": self.audio_loss.load(Relaxed),
        })
    }

    fn audio_sample(&self, sample: &webrtc::media::Sample) {
        let lost = sample
            .prev_dropped_packets
            .saturating_sub(sample.prev_padding_packets);
        self.audio_loss.fetch_add(u64::from(lost), Relaxed);
    }
}

pub(super) fn bind(peer: &Arc<Peer>, enabled: bool) {
    if enabled {
        let weak = Arc::downgrade(peer);
        let transport = peer.rtc.sctp().transport();
        transport
            .ice_transport()
            .on_selected_candidate_pair_change(Box::new(move |pair| {
                use webrtc::ice_transport::ice_candidate_type::RTCIceCandidateType::Relay;
                if let Some(peer) = weak.upgrade() {
                    peer.media
                        .relay
                        .store(pair.local.typ == Relay || pair.remote.typ == Relay, Relaxed);
                }
                Box::pin(async {})
            }));
    }
    let weak = Arc::downgrade(peer);
    peer.rtc.on_track(Box::new(move |track, _, _| {
        let weak = weak.clone();
        Box::pin(async move {
            let Some(peer) = weak.upgrade() else {
                return;
            };
            if !enabled {
                peer.stop();
                return;
            }
            let mut tracks = peer.media.tracks.lock().await;
            if tracks.len() >= 2 || !tracks.insert(track.ssrc()) {
                drop(tracks);
                peer.stop();
                return;
            }
            drop(tracks);
            let weak = Arc::downgrade(&peer);
            tauri::async_runtime::spawn(async move {
                if receive(weak.clone(), track).await.is_err() {
                    if let Some(peer) = weak.upgrade() {
                        peer.stop();
                    }
                }
            });
        })
    }));
}

impl Peer {
    pub(super) async fn request_keyframe(&self) -> Result<()> {
        for recovery in self.media.video.lock().await.values() {
            recovery.request(&self.media);
        }
        Ok(())
    }
}

#[derive(Default)]
struct Clock {
    last: Option<u32>,
    ticks: u64,
}

impl Clock {
    fn timestamp(&mut self, current: u32, rate: u32) -> u64 {
        if let Some(last) = self.last.replace(current) {
            self.ticks += u64::from(current.wrapping_sub(last));
        }
        self.ticks * 1_000_000 / u64::from(rate.max(1))
    }
}

struct Output {
    track: String,
    codec: RTCRtpCodecCapability,
    clock: Clock,
}

impl Output {
    fn packet(&mut self, timestamp: u32, bytes: Bytes, keyframe: bool) -> BinaryPacket {
        BinaryPacket {
            header: BinaryHeader::Media {
                track: self.track.clone(),
                codec: self.codec.mime_type.clone(),
                timestamp: self.clock.timestamp(timestamp, self.codec.clock_rate),
                keyframe,
                sample_rate: self.codec.clock_rate,
                channels: self.codec.channels,
            },
            bytes,
        }
    }
}

async fn receive(peer: Weak<Peer>, track: Arc<TrackRemote>) -> Result<()> {
    let output = Output {
        track: track.id(),
        codec: track.codec().capability,
        clock: Clock::default(),
    };
    match output.codec.mime_type.to_ascii_lowercase().as_str() {
        "video/h264" => video::<H264Packet>(peer, track, output).await,
        "video/h265" => video::<Hevc>(peer, track, output).await,
        "video/vp8" => video::<Vp8Packet>(peer, track, output).await,
        "audio/opus" => audio(peer, track, output).await,
        _ => Err(Error::Invalid),
    }
}

async fn audio(peer: Weak<Peer>, track: Arc<TrackRemote>, mut output: Output) -> Result<()> {
    let mut builder = SampleBuilder::new(MAX_BUFFERED_PACKETS, OpusPacket, output.codec.clock_rate)
        .with_max_time_delay(MAX_REORDER_DELAY);
    let mut frame = (0, 0usize);
    while let Ok((packet, _)) = track.read_rtp().await {
        let current = peer.upgrade().ok_or(Error::Closed)?;
        if current.is_closed() {
            break;
        }
        if frame.0 != packet.header.timestamp {
            frame = (packet.header.timestamp, 0);
        }
        frame.1 += packet.payload.len();
        if frame.1 > MAX_BINARY_BYTES {
            return Err(Error::Capacity);
        }
        builder.push(packet);
        while let Some(sample) = builder.pop() {
            current.media.audio_sample(&sample);
            let packet = output.packet(sample.packet_timestamp, sample.data, true);
            current.push_binary(packet).await;
        }
    }
    Ok(())
}

async fn video<D: VideoPayload>(
    peer: Weak<Peer>,
    track: Arc<TrackRemote>,
    mut output: Output,
) -> Result<()> {
    let recovery = Recovery::start(peer.clone(), track.ssrc());
    peer.upgrade()
        .ok_or(Error::Closed)?
        .media
        .video
        .lock()
        .await
        .insert(track.ssrc(), recovery.clone());
    let mut builder = Assembler::<D>::default();
    loop {
        // TrackRemote::read_rtp is not cancel-safe. Retain the read across reorder timeouts.
        let read = track.read_rtp();
        tokio::pin!(read);
        let result = loop {
            let Some(deadline) = builder.deadline() else {
                break read.await;
            };
            tokio::select! {
                result = &mut read => break result,
                _ = tokio::time::sleep_until(deadline) => {
                    process(&peer, &mut builder, None, (&mut output, &recovery)).await?;
                }
            }
        };
        let Ok((packet, _)) = result else {
            return Ok(());
        };
        process(&peer, &mut builder, Some(packet), (&mut output, &recovery)).await?;
    }
}

async fn process<D: VideoPayload>(
    peer: &Weak<Peer>,
    builder: &mut Assembler<D>,
    packet: Option<webrtc::rtp::packet::Packet>,
    (output, recovery): (&mut Output, &Recovery),
) -> Result<()> {
    let current = peer
        .upgrade()
        .filter(|peer| !peer.is_closed())
        .ok_or(Error::Closed)?;
    let media = &current.media;
    builder.set_relay(media.relay.load(Relaxed));
    let now = Instant::now();
    let mut overflow = packet.and_then(|packet| {
        media.video_packets.fetch_add(1, Relaxed);
        media
            .video_bytes
            .fetch_add(packet.payload.len() as u64, Relaxed);
        builder.push(packet, now)
    });
    while let Some(event) = overflow.take().or_else(|| builder.pop(now)) {
        let Assembly::Complete {
            timestamp,
            data,
            started,
            skipped,
        } = event
        else {
            media.assembly_drops.fetch_add(1, Relaxed);
            recovery.request(media);
            continue;
        };
        media.video_frames.fetch_add(1, Relaxed);
        if skipped {
            media.assembly_drops.fetch_add(1, Relaxed);
        }
        media
            .max_assembly_ms
            .fetch_max(started.elapsed().as_millis() as u64, Relaxed);
        let keyframe = is_keyframe(&output.codec.mime_type, &data);
        if keyframe {
            media.keyframes.fetch_add(1, Relaxed);
            recovery.received();
        } else if output.clock.last.is_none() {
            recovery.request(media);
        }
        current
            .push_binary(output.packet(timestamp, data, keyframe))
            .await;
    }
    Ok(())
}

fn is_keyframe(codec: &str, bytes: &[u8]) -> bool {
    if codec.eq_ignore_ascii_case("video/vp8") {
        return bytes.first().is_some_and(|value| value & 1 == 0);
    }
    bytes.windows(4).any(|part| {
        if part[..3] != [0, 0, 1] {
            return false;
        }
        if codec.eq_ignore_ascii_case("video/h265") {
            matches!((part[3] >> 1) & 0x3f, 16..=21)
        } else {
            part[3] & 0x1f == 5
        }
    })
}

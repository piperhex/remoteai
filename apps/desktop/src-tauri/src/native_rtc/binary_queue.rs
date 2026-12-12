use super::{BinaryHeader, BinaryPacket, MAX_BINARY_BYTES};
use serde_json::{json, Value};
use std::{collections::VecDeque, time::Instant};

const MAX_RECORDS: usize = 512;
const MAX_VIDEO: usize = 64;
const MAX_AUDIO: usize = 16;
const MAX_AUDIO_BYTES: usize = 64 * 1024;
const BATCH_BYTES: usize = 256 * 1024;
const BATCH_PACKETS: usize = 32;

#[derive(Default)]
struct Lane {
    items: VecDeque<BinaryPacket>,
    bytes: usize,
}

impl Lane {
    fn push(&mut self, packet: BinaryPacket) {
        self.bytes += packet.bytes.len();
        self.items.push_back(packet);
    }

    fn pop(&mut self) -> Option<BinaryPacket> {
        let packet = self.items.pop_front()?;
        self.bytes -= packet.bytes.len();
        Some(packet)
    }
}

#[derive(Default)]
pub(super) struct BinaryQueue {
    data: Lane,
    audio: Lane,
    video: Lane,
    arrivals: VecDeque<Instant>,
    needs_key: bool,
    dropped: u64,
    max_wait_ms: u64,
    next: usize,
}

#[derive(PartialEq, Debug)]
pub(super) enum PushResult {
    Queued,
    Notify,
    Overflow,
    Recover,
}

impl BinaryQueue {
    pub(super) fn push(&mut self, packet: BinaryPacket) -> PushResult {
        let idle = self.data.items.is_empty()
            && self.video.items.is_empty()
            && self.audio.items.is_empty();
        match &packet.header {
            BinaryHeader::Data { .. } => {
                if self.data.items.len() >= MAX_RECORDS
                    || self.data.bytes + packet.bytes.len() > MAX_BINARY_BYTES
                {
                    return PushResult::Overflow;
                }
                self.data.push(packet);
            }
            BinaryHeader::Media { codec, .. } if codec.eq_ignore_ascii_case("audio/opus") => {
                self.audio.push(packet);
                while self.audio.items.len() > MAX_AUDIO || self.audio.bytes > MAX_AUDIO_BYTES {
                    self.audio.pop();
                }
            }
            BinaryHeader::Media { keyframe, .. } => {
                let key = *keyframe;
                if let Some(result) = self.push_video(packet, key) {
                    return result;
                }
            }
        }
        if idle {
            PushResult::Notify
        } else {
            PushResult::Queued
        }
    }

    fn exceeds_video_limit(&self, incoming: usize) -> bool {
        self.video.items.len() >= MAX_VIDEO || self.video.bytes + incoming > MAX_BINARY_BYTES
    }

    // If a newer random-access picture is already queued, preserve its entire dependency chain.
    fn trim_to_key(&mut self) {
        let Some(prefix) = self.video.items.iter().rposition(|packet| {
            matches!(packet.header, BinaryHeader::Media { keyframe: true, .. })
        }) else {
            return;
        };
        for _ in 0..prefix {
            self.arrivals.pop_front();
            self.video.pop();
        }
        self.dropped += prefix as u64;
    }

    fn push_video(&mut self, packet: BinaryPacket, key: bool) -> Option<PushResult> {
        if self.needs_key && !key {
            self.dropped += 1;
            return Some(PushResult::Queued);
        }
        if !key && self.exceeds_video_limit(packet.bytes.len()) {
            self.trim_to_key();
        }
        if self.exceeds_video_limit(packet.bytes.len()) {
            self.dropped += self.video.items.len() as u64;
            self.video = Lane::default();
            self.arrivals.clear();
            if !key || packet.bytes.len() > MAX_BINARY_BYTES {
                self.needs_key = true;
                self.dropped += 1;
                return Some(PushResult::Recover);
            }
        }
        self.needs_key = false;
        self.video.push(packet);
        self.arrivals.push_back(Instant::now());
        None
    }

    fn pop_video(&mut self) -> Option<BinaryPacket> {
        let arrival = self.arrivals.pop_front()?;
        self.max_wait_ms = self.max_wait_ms.max(arrival.elapsed().as_millis() as u64);
        self.video.pop()
    }

    // Preserve order within each track. Carry the next lane across large atomic IPC records.
    fn pop(&mut self) -> Option<BinaryPacket> {
        for _ in 0..3 {
            let lane = self.next;
            self.next = (lane + 1) % 3;
            let packet = match lane {
                0 => self.audio.pop(),
                1 => self.data.pop(),
                _ => self.pop_video(),
            };
            if packet.is_some() {
                return packet;
            }
        }
        None
    }

    pub(super) fn take_batch(&mut self) -> Vec<BinaryPacket> {
        let mut batch = Vec::new();
        let mut bytes = 0;
        while batch.len() < BATCH_PACKETS && bytes < BATCH_BYTES {
            let Some(packet) = self.pop() else { break };
            bytes += packet.bytes.len();
            batch.push(packet);
        }
        batch
    }

    pub(super) fn append_stats(&self, stats: &mut Value) {
        stats["ipcVideoDrops"] = json!(self.dropped);
        stats["ipcVideoQueue"] = json!(self.video.items.len());
        stats["ipcVideoMaxMs"] = json!(self.max_wait_ms);
        stats["ipcVideoAgeMs"] =
            json!(self.arrivals.front().map_or(0, |v| v.elapsed().as_millis()));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use bytes::Bytes;

    fn frame(codec: &str, keyframe: bool, size: usize) -> BinaryPacket {
        BinaryPacket {
            header: BinaryHeader::Media {
                track: String::new(),
                codec: codec.into(),
                timestamp: 0,
                keyframe,
                sample_rate: 90_000,
                channels: 0,
            },
            bytes: Bytes::from(vec![1; size]),
        }
    }

    #[test]
    fn reuses_the_newest_complete_chain_under_ipc_pressure() {
        let mut queue = BinaryQueue::default();
        for i in 0..MAX_VIDEO {
            queue.push(frame("video/h264", i % 16 == 0, i + 1));
        }
        assert_eq!(
            queue.push(frame("video/h264", false, 65)),
            PushResult::Queued
        );
        let batch = queue.take_batch();
        assert_eq!(queue.dropped, 48);
        assert_eq!(
            batch.iter().map(|p| p.bytes.len()).collect::<Vec<_>>(),
            (49..=65).collect::<Vec<_>>()
        );
        assert!(queue.arrivals.is_empty());
        assert_eq!(queue.video.bytes, 0);
    }

    #[test]
    fn full_video_lane_does_not_close_peer_or_starve_audio_and_control() {
        let mut queue = BinaryQueue::default();
        assert_eq!(
            queue.push(frame("video/h264", true, MAX_BINARY_BYTES)),
            PushResult::Notify
        );
        queue.push(frame("audio/opus", false, 32));
        queue.push(BinaryPacket {
            header: BinaryHeader::Data { key: String::new() },
            bytes: Bytes::from_static(b"test"),
        });
        let batch = queue.take_batch();
        assert_eq!(
            batch.iter().map(|p| p.bytes.len()).collect::<Vec<_>>(),
            [32, 4, MAX_BINARY_BYTES]
        );
        for i in 0..MAX_VIDEO {
            queue.push(frame("video/h264", i == 0, 64));
        }
        assert_eq!(
            queue.push(frame("video/h264", false, 64)),
            PushResult::Recover
        );
        assert_eq!(
            queue.push(frame("video/h264", false, 64)),
            PushResult::Queued
        );
        assert!(queue.take_batch().is_empty());
        assert_eq!(
            queue.push(frame("video/h264", true, 64)),
            PushResult::Notify
        );
        assert_eq!(queue.take_batch().len(), 1);
    }
}

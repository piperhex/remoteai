//! Pace video after the WebRTC NACK responder, before SRTP. Audio, RTCP and SCTP never wait on this writer.
use async_trait::async_trait;
use std::{
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use webrtc::{
    interceptor::{
        stream_info::StreamInfo, Attributes, Error, Interceptor, InterceptorBuilder, RTCPReader,
        RTCPWriter, RTPReader, RTPWriter,
    },
    rtp::packet::Packet,
};

#[cfg(windows)]
#[path = "pacing_clock.rs"]
mod clock;
#[path = "repair.rs"]
mod repair;

const MTU: usize = 1200;
const SMALL_FRAME: usize = 24 * MTU;
const FIRST_BURST: usize = 8 * MTU;
const PACING_WINDOW_US: u64 = 60_000;
const GROUP_US: u64 = 3_000;
const BURST_RATE_MULTIPLIER: u64 = 4;
const YIELD_PACKETS: usize = 12;

/// Original video bytes through the receiver's highest sequence, plus bytes sent after it.
#[derive(Clone, Copy, Debug)]
pub(super) struct Receipt {
    pub started: Instant,
    pub sent: Instant,
    pub bytes: u64,
    pub pending: u64,
}

#[derive(Debug, Default, Clone, Copy)]
pub(super) struct Delivery {
    /// Successfully written original video payload, excluding RTP headers and retries.
    pub bytes: u64,
    pub min_target_bps: Option<u32>,
    pub packets: u64,
    pub frames: u64,
    pub new_requests: u64,
    pub repairs: u64,
    pub repair_requests: u64,
    pub peak_write: Duration,
    pub peak_frame: Duration,
    pub occupied: Duration,
}

impl Delivery {
    pub fn merge(&mut self, next: Self) {
        self.bytes += next.bytes;
        if let Some(target) = next.min_target_bps {
            self.note_target(target);
        }
        self.packets += next.packets;
        self.frames += next.frames;
        self.new_requests += next.new_requests;
        self.repair_requests += next.repair_requests;
        self.repairs += next.repairs;
        self.peak_write = self.peak_write.max(next.peak_write);
        self.peak_frame = self.peak_frame.max(next.peak_frame);
        self.occupied += next.occupied;
    }

    fn note_target(&mut self, target: u32) {
        self.min_target_bps = Some(self.min_target_bps.unwrap_or(target).min(target));
    }

    pub fn bitrate(&self, elapsed: Duration) -> u32 {
        (self.bytes.saturating_mul(8_000_000) / (elapsed.as_micros() as u64).max(1))
            .min(u64::from(u32::MAX)) as u32
    }
}

#[derive(Default)]
struct Schedule {
    start: Option<Instant>,
    group_bytes: usize,
    next_group: usize,
    sent: usize,
    packets: usize,
    window_us: u64,
    bytes: usize,
}

impl Schedule {
    fn new(bitrate: u32, bytes: usize) -> Self {
        // A six-frame IDR at 60 FPS spans about 25 ms, leaving headroom for audio and control.
        // Bound deliberate delay on large IDRs. Late Windows timer wakes must not compound.
        let burst_rate = u64::from(bitrate.max(1)) * BURST_RATE_MULTIPLIER;
        let window_us = (bytes as u64 * 8_000_000 / burst_rate).min(PACING_WINDOW_US);
        let group_bytes = (bytes as u64 * GROUP_US / window_us.max(1)) as usize;
        Self {
            group_bytes: group_bytes.max(4 * MTU),
            next_group: group_bytes.max(FIRST_BURST),
            bytes,
            window_us,
            ..Self::default()
        }
    }

    fn next(&mut self, bytes: usize, now: Instant) -> Slot {
        let start = *self.start.get_or_insert(now);
        if self.bytes == 0 {
            return Slot::Send;
        }
        let previous = self.sent;
        self.sent += bytes;
        self.packets += 1;
        if self.bytes > SMALL_FRAME && previous >= self.next_group {
            self.next_group += self.group_bytes;
            let offset =
                (self.window_us * previous as u64 / self.bytes as u64).min(PACING_WINDOW_US);
            let deadline = start + Duration::from_micros(offset);
            if deadline > now {
                return Slot::Sleep(deadline);
            }
            return Slot::Yield;
        }
        if self.packets.is_multiple_of(YIELD_PACKETS) {
            return Slot::Yield;
        }
        Slot::Send
    }
}

#[derive(Debug, PartialEq)]
enum Slot {
    Send,
    Retry,
    Sleep(Instant),
    Yield,
    Suppress,
}

#[derive(Default)]
struct State {
    schedule: Schedule,
    repairs: repair::History,
    delivery: Delivery,
    bitrate: u32,
}

impl State {
    fn reserve(&mut self, packet: &Packet, now: Instant) -> Slot {
        let bytes = packet.payload.len() + 12;
        match self
            .repairs
            .classify(packet.header.sequence_number, now, self.bitrate, bytes)
        {
            repair::Action::Original => {
                self.delivery.note_target(self.bitrate);
                self.delivery.packets += 1;
                self.schedule.next(bytes, now)
            }
            repair::Action::Retry => {
                self.delivery.repair_requests += 1;
                self.delivery.repairs += 1;
                Slot::Retry
            }
            repair::Action::Suppress => {
                self.delivery.repair_requests += 1;
                Slot::Suppress
            }
        }
    }

    fn written(&mut self, started: Instant, marker: bool, bytes: usize) {
        self.delivery.bytes += bytes as u64;
        self.delivery.peak_write = self.delivery.peak_write.max(started.elapsed());
        if let Some(start) = self.schedule.start.filter(|_| marker) {
            self.delivery.frames += 1;
            let elapsed = start.elapsed();
            self.delivery.occupied += elapsed;
            self.delivery.peak_frame = self.delivery.peak_frame.max(elapsed);
        }
    }
}

#[derive(Default, Clone)]
pub(crate) struct Pacer(Arc<Mutex<State>>);

impl Pacer {
    pub fn prepare_probe(&self, bitrate: u32) {
        self.set_rate(bitrate, 0);
    }

    pub fn set_rate(&self, bitrate: u32, bytes: usize) {
        let mut state = self.0.lock().unwrap();
        state.schedule = Schedule::new(bitrate, bytes);
        state.bitrate = bitrate;
    }

    pub(super) fn take_sample(&self) -> Delivery {
        let mut state = self.0.lock().unwrap();
        let mut sample = std::mem::take(&mut state.delivery);
        sample.new_requests = state.repairs.take_new_requests();
        sample
    }

    pub(super) fn progress(&self, sequence: u32) -> Option<Receipt> {
        self.0.lock().unwrap().repairs.progress(sequence as u16)
    }
}

type Writer = Arc<dyn RTPWriter + Send + Sync>;

struct PacedVideo {
    pacer: Pacer,
    next: Writer,
    #[cfg(windows)]
    clock: clock::Clock,
}

#[async_trait]
impl RTPWriter for PacedVideo {
    async fn write(&self, packet: &Packet, attrs: &Attributes) -> Result<usize, Error> {
        let state = &self.pacer.0;
        let slot = state.lock().unwrap().reserve(packet, Instant::now());
        match slot {
            #[cfg(windows)]
            Slot::Sleep(deadline) => self.clock.wait(deadline).await,
            #[cfg(not(windows))]
            Slot::Sleep(deadline) => tokio::time::sleep_until(deadline.into()).await,
            Slot::Yield => tokio::task::yield_now().await,
            Slot::Suppress => return Ok(0),
            Slot::Send | Slot::Retry => {}
        }
        let started = Instant::now();
        let result = self.next.write(packet, attrs).await;
        let original = result.is_ok() && slot != Slot::Retry;
        let bytes = if original { packet.payload.len() } else { 0 };
        state
            .lock()
            .unwrap()
            .written(started, original && packet.header.marker, bytes);
        result
    }
}

impl InterceptorBuilder for Pacer {
    fn build(&self, _: &str) -> Result<Arc<dyn Interceptor + Send + Sync>, Error> {
        Ok(Arc::new(self.clone()))
    }
}

#[async_trait]
impl Interceptor for Pacer {
    async fn bind_local_stream(&self, info: &StreamInfo, writer: Writer) -> Writer {
        if !info.mime_type.starts_with("video/") || info.associated_stream.is_some() {
            return writer;
        }
        Arc::new(PacedVideo {
            pacer: self.clone(),
            next: writer,
            #[cfg(windows)]
            clock: clock::Clock::default(),
        })
    }

    async fn bind_rtcp_reader(
        &self,
        reader: Arc<dyn RTCPReader + Send + Sync>,
    ) -> Arc<dyn RTCPReader + Send + Sync> {
        reader
    }

    async fn bind_rtcp_writer(
        &self,
        writer: Arc<dyn RTCPWriter + Send + Sync>,
    ) -> Arc<dyn RTCPWriter + Send + Sync> {
        writer
    }

    async fn bind_remote_stream(
        &self,
        _: &StreamInfo,
        reader: Arc<dyn RTPReader + Send + Sync>,
    ) -> Arc<dyn RTPReader + Send + Sync> {
        reader
    }

    async fn unbind_local_stream(&self, _: &StreamInfo) {}
    async fn unbind_remote_stream(&self, _: &StreamInfo) {}
    async fn close(&self) -> Result<(), Error> {
        Ok(())
    }
}

#[cfg(test)]
#[path = "pacing_tests.rs"]
mod tests;

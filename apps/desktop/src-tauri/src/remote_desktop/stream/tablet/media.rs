//! One access unit per record. Never skip a reference frame at the sender.
//! A stalled receiver gets a fresh encoder and keyframe on the same display.
use super::{
    cursor,
    input::Input,
    wire::{self, Connection, Control, Hello},
    Failure, Mode, Route, Status,
};
use crate::remote_desktop::{
    monitors::Monitor,
    stream::{codec::VideoCodec, encoder::Encoder, Profile},
    DesktopError,
};
use serde::Serialize;
use std::{
    io,
    path::Path,
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncRead, AsyncWrite, AsyncWriteExt},
    sync::{mpsc, watch},
    time::{interval, timeout, MissedTickBehavior},
};

const STALL: Duration = Duration::from_secs(3);
const WRITE_LIMIT: Duration = Duration::from_millis(800);

#[derive(Serialize)]
struct Ready {
    mode: Mode,
    route: Route,
    bitrate: u32,
    codec: VideoCodec,
    // Receivers must omit timing fields when connected to an older, strict reader.
    #[serde(rename = "decodeTiming")]
    decode_timing: bool,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum Exit {
    End,
    Pause,
    Retry,
}

fn bitrate(mode: Mode, route: Route) -> u32 {
    let pixels = u64::from(mode.width) * u64::from(mode.height) * u64::from(mode.fps);
    let (divisor, cap) = match route {
        Route::Usb => (15, 64_000_000),
        Route::Lan => (28, 32_000_000),
    };
    (pixels / divisor).clamp(6_000_000, cap) as u32
}

fn codec_order(avc: bool, hevc: bool) -> [(bool, VideoCodec); 2] {
    let avc = (avc, VideoCodec::H264);
    let hevc = (hevc, VideoCodec::H265);
    // Intel Macs can report hardware HEVC yet buffer several hundred milliseconds of
    // tablet input feedback. Prefer low-latency AVC and keep HEVC for HEVC-only modes.
    if cfg!(target_os = "macos") {
        [avc, hevc]
    } else {
        [hevc, avc]
    }
}

// A new helper can see a revoked grant even after the host's preflight passed.
fn encoder_candidate<T>(result: Result<T, DesktopError>) -> Result<Option<T>, Failure> {
    match result {
        Ok(value) => Ok(Some(value)),
        #[cfg(target_os = "macos")]
        Err(DesktopError::ScreenPermission | DesktopError::InputPermission) => {
            Err(Failure::MacPermissions)
        }
        Err(_) => Ok(None),
    }
}

async fn start(
    path: &Path,
    monitor: &Monitor,
    hello: &Hello,
    route: Route,
) -> Result<(Encoder, Profile, Vec<u8>), Failure> {
    let mode = hello.mode;
    for (allowed, codec) in codec_order(hello.avc, hello.hevc) {
        if !allowed {
            continue;
        }
        let profile = Profile {
            width: mode.width,
            fps: mode.fps,
            bitrate: bitrate(mode, route),
            codec,
            adaptive_resolution: false,
            adaptive_fps: false,
        };
        #[cfg(windows)]
        let open = Encoder::open;
        #[cfg(target_os = "macos")]
        let open = Encoder::open_tablet;
        if let Some((encoder, frame)) = encoder_candidate(open(path, profile, monitor).await)? {
            if (encoder.width, encoder.height) != (mode.width, mode.height) {
                return Err(Failure::Mode);
            }
            return Ok((encoder, profile, frame));
        }
    }
    Err(Failure::Mode)
}

pub(super) async fn stream(
    path: &Path,
    display: Monitor,
    conn: &mut Connection,
    status: &watch::Sender<Status>,
    refresh: Option<super::refresh::Control>,
) -> Result<Exit, Failure> {
    let (mut encoder, profile, first) = start(path, &display, &conn.hello, conn.route).await?;
    let mode = conn.hello.mode;
    let ready = Ready {
        mode,
        route: conn.route,
        bitrate: profile.bitrate,
        codec: profile.codec,
        decode_timing: true,
    };
    let (mut input, mut output) = tokio::io::split(&mut conn.socket);
    let (sender, receiver) = mpsc::channel(48);
    let mut pump = Pump {
        input: Input::start(display, &conn.hello),
        receiver,
        status,
        refresh,
        profile,
        mode,
        route: conn.route,
        stats: Feedback::new(),
        max_bitrate: profile.bitrate,
    };
    let handle = async {
        wire::send_json(&mut output, ready).await?;
        send_frame(&mut output, &first).await
    };
    if !matches!(timeout(WRITE_LIMIT, handle).await, Ok(Ok(()))) {
        return Ok(Exit::Retry);
    }
    pump.stats.sent(first.len());
    // Keep one reader future alive across video writes. Cancelling a partial read would
    // corrupt the next length prefix and could turn input payload bytes into commands.
    let reason = tokio::select! {
        reason = read_controls(&mut input, sender) => reason,
        result = pump.run(&mut encoder, &mut output) => result.unwrap_or(Exit::Retry),
    };
    encoder.stop().await;
    Ok(reason)
}

async fn read_controls(
    input: &mut (impl AsyncRead + Unpin),
    sender: mpsc::Sender<Control>,
) -> Exit {
    while let Ok(event) = wire::read_json(input).await {
        // The peer may close immediately after a terminal message. Never race that EOF
        // against a queued command, or an explicit disconnect becomes a reconnect.
        match event {
            Control::Bye => return Exit::End,
            Control::Pause => return Exit::Pause,
            _ => {
                if sender.send(event).await.is_err() {
                    break;
                }
            }
        }
    }
    Exit::Retry
}

struct Pump<'a> {
    input: Input,
    receiver: mpsc::Receiver<Control>,
    status: &'a watch::Sender<Status>,
    refresh: Option<super::refresh::Control>,
    profile: Profile,
    mode: Mode,
    route: Route,
    stats: Feedback,
    max_bitrate: u32,
}

impl Pump<'_> {
    async fn run(
        &mut self,
        encoder: &mut Encoder,
        output: &mut (impl AsyncWrite + Unpin),
    ) -> io::Result<Exit> {
        let mut pointer = cursor::Sender::default();
        let mut timer = interval(Duration::from_millis(500));
        timer.set_missed_tick_behavior(MissedTickBehavior::Skip);
        loop {
            tokio::select! {
                event = self.receiver.recv() => {
                    let Some(event) = event else { return Ok(Exit::Retry) };
                    if let Some(reason) = self.control(event, encoder).await { return Ok(reason); }
                }
                frame = encoder.next() => {
                    let Ok(frame) = frame else { return Ok(Exit::Retry) };
                    timeout(WRITE_LIMIT, send_frame(output, &frame)).await??;
                    self.stats.sent(frame.len());
                }
                changed = self.input.cursor.changed() => {
                    if changed.is_err() { return Ok(Exit::Retry); }
                    let cursor = self.input.cursor.borrow_and_update().clone();
                    timeout(WRITE_LIMIT, pointer.send(output, cursor)).await??;
                }
                _ = timer.tick() => {
                    #[cfg(windows)]
                    if encoder.power_changed() {
                        return Ok(Exit::Retry);
                    }
                    if self.stats.stalled(self.profile.fps) {
                        return Ok(Exit::Retry);
                    }
                    self.update(encoder).await;
                    // Keep static desktop sessions live without fabricating video frames.
                    timeout(WRITE_LIMIT, output.write_u32(0)).await??;
                }
            }
        }
    }

    async fn control(&mut self, event: Control, encoder: &mut Encoder) -> Option<Exit> {
        match event {
            Control::Bye => return Some(Exit::End),
            Control::Pause => return Some(Exit::Pause),
            Control::Ack {
                received,
                decoded,
                hz,
                decode_ms,
            } => {
                if !self.stats.ack(received, decoded) {
                    return Some(Exit::Retry);
                }
                self.stats.measure(hz, decode_ms);
                if decoded > 0 && self.status.borrow().route.is_none() {
                    let mut status = Status::connected(self.route, self.mode);
                    status.refresh = self.refresh.take();
                    status.codec = Some(self.profile.codec);
                    status.hz = self.stats.hz;
                    self.status.send_replace(status);
                }
            }
            Control::Input { events } => {
                if self.stats.decoded == 0 || !self.input.send(events) {
                    return Some(Exit::Retry);
                }
            }
            Control::Keyframe => {
                if self.stats.last_keyframe.elapsed() >= Duration::from_millis(500) {
                    if encoder.request_keyframe().await.is_err() {
                        return Some(Exit::Retry);
                    }
                    self.stats.last_keyframe = Instant::now();
                }
            }
        }
        None
    }

    async fn update(&mut self, encoder: &mut Encoder) {
        let s = &mut self.stats;
        let seconds = s.start.elapsed().as_secs_f64();
        if seconds < 0.95 || s.decoded == 0 {
            return;
        }
        let pending = s.sent - s.received;
        self.status.send_modify(|status| s.report(status, seconds));
        let mut next = self.profile;
        if pending > u64::from(next.fps / 7).max(10) {
            next.bitrate = (next.bitrate * 3 / 4).max(4_000_000);
        } else if pending <= 8 {
            next.bitrate = (next.bitrate + 1_000_000).min(self.max_bitrate);
        }
        if next != self.profile && encoder.update(next).await.unwrap_or(false) {
            self.profile = next;
        }
        s.start = Instant::now();
        s.previous = s.decoded;
        s.previous_received = s.received;
        s.previous_sent = s.sent;
        s.bytes = 0;
    }
}

async fn send_frame(output: &mut (impl AsyncWrite + Unpin), frame: &[u8]) -> io::Result<()> {
    if frame.is_empty() || frame.len() > wire::MAX_FRAME {
        return Err(io::ErrorKind::InvalidData.into());
    }
    output.write_u32(frame.len() as u32).await?;
    output.write_all(frame).await?;
    output.flush().await
}

struct Feedback {
    start: Instant,
    last_ack: Instant,
    last_keyframe: Instant,
    bytes: usize,
    sent: u64,
    received: u64,
    decoded: u64,
    previous: u64,
    previous_received: u64,
    previous_sent: u64,
    hz: Option<f32>,
    decode_ms: Option<f64>,
}

impl Feedback {
    fn new() -> Self {
        let now = Instant::now();
        Self {
            start: now,
            last_ack: now,
            last_keyframe: now,
            bytes: 0,
            sent: 0,
            received: 0,
            decoded: 0,
            previous: 0,
            previous_received: 0,
            previous_sent: 0,
            hz: None,
            decode_ms: None,
        }
    }

    fn sent(&mut self, bytes: usize) {
        self.sent += 1;
        self.bytes += bytes;
    }

    fn measure(&mut self, hz: Option<f32>, decode_ms: Option<f64>) {
        if let Some(rate) = hz.filter(|rate| (1.0..=1000.0).contains(rate)) {
            self.hz = Some(rate);
        }
        if let Some(ms) = decode_ms.filter(|ms| (0.0..=60_000.0).contains(ms)) {
            self.decode_ms = Some(ms);
        }
    }

    fn report(&self, status: &mut Status, seconds: f64) {
        status.fps = ((self.sent - self.previous_sent) as f64 / seconds).round() as u32;
        status.received = Some((self.received - self.previous_received) as f64 / seconds);
        status.decoded = Some((self.decoded - self.previous) as f64 / seconds);
        status.hz = self.hz;
        status.bitrate = (self.bytes as f64 * 8.0 / seconds) as u32;
        status.decode_ms = self.decode_ms;
        // Separate frames in transit from frames already queued at the decoder.
        status.pending = (self.sent - self.received) as u32;
        status.decode_pending = Some(self.received - self.decoded);
    }

    fn ack(&mut self, received: u64, decoded: u64) -> bool {
        if received < self.received
            || decoded < self.decoded
            || decoded > received
            || received > self.sent
        {
            return false;
        }
        self.received = received;
        self.decoded = decoded;
        self.last_ack = Instant::now();
        true
    }

    fn stalled(&self, fps: u32) -> bool {
        self.last_ack.elapsed() >= STALL || self.sent - self.decoded > u64::from(fps / 2).max(20)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "macos")]
    #[test]
    fn denied_capture_stops_codec_fallback_with_the_tablet_permission_key() {
        use DesktopError::{InputPermission, ScreenPermission};
        for error in [ScreenPermission, InputPermission] {
            let failure = encoder_candidate::<()>(Err(error)).unwrap_err();
            assert_eq!(failure.key(), "client.tabletDisplay.macPermissions");
        }
    }

    #[test]
    fn ordinary_encoder_errors_still_allow_the_next_codec() {
        let failed = Err(DesktopError::Platform);
        assert_eq!(encoder_candidate::<()>(failed), Ok(None));
    }

    #[test]
    fn prefers_the_host_codec_but_never_requires_both_decoders() {
        let offered = |avc, hevc| {
            codec_order(avc, hevc)
                .into_iter()
                .filter_map(|(enabled, codec)| enabled.then_some(codec))
                .collect::<Vec<_>>()
        };
        assert_eq!(offered(true, false), [VideoCodec::H264]);
        assert_eq!(offered(false, true), [VideoCodec::H265]);
        #[cfg(target_os = "macos")]
        assert_eq!(offered(true, true), [VideoCodec::H264, VideoCodec::H265]);
        #[cfg(windows)]
        assert_eq!(offered(true, true), [VideoCodec::H265, VideoCodec::H264]);
    }

    #[test]
    fn reports_receiver_throughput_and_decode_queue_separately_from_network_backlog() {
        let mut s = Feedback::new();
        let mut status = Status::default();
        for _ in 0..10 {
            s.sent(100);
        }
        assert!(s.ack(9, 6));
        s.measure(Some(60.0), None);
        s.report(&mut status, 2.0);
        assert_eq!(status.received, Some(4.5));
        assert_eq!(status.decoded, Some(3.0));
        assert_eq!(status.pending, 1);
        assert_eq!(status.decode_pending, Some(3));
        assert_eq!(status.decode_ms, None);
        s.previous_received = s.received;
        s.previous = s.decoded;
        assert!(s.ack(10, 10));
        s.measure(None, Some(4.75));
        s.measure(Some(f32::NAN), Some(-1.0));
        s.report(&mut status, 1.0);
        assert_eq!(status.received, Some(1.0));
        assert_eq!(status.decoded, Some(4.0));
        assert_eq!(status.hz, Some(60.0));
        assert_eq!(status.decode_ms, Some(4.75));
        assert_eq!(status.decode_pending, Some(0));
    }

    #[test]
    fn feedback_is_monotonic_and_stale_frames_trigger_clean_restart() {
        let mut s = Feedback::new();
        s.sent(100);
        assert!(!s.ack(2, 1));
        assert!(s.ack(1, 1));
        assert!(!s.ack(1, 0));
        assert!(!s.ack(0, 1));
        for _ in 0..73 {
            s.sent(100);
        }
        assert!(s.stalled(144));
        assert!(s.ack(74, 74));
        assert!(!s.stalled(144));
    }

    #[tokio::test]
    async fn terminal_commands_survive_an_immediate_eof() {
        for (action, expected) in [("bye", Exit::End), ("pause", Exit::Pause)] {
            let mut data = Vec::new();
            wire::send_json(&mut data, serde_json::json!({ "type": action }))
                .await
                .unwrap();
            let (tx, _rx) = mpsc::channel(1);
            assert_eq!(read_controls(&mut data.as_slice(), tx).await, expected);
        }
        let (tx, _rx) = mpsc::channel(1);
        assert_eq!(read_controls(&mut &[][..], tx).await, Exit::Retry);
    }

    #[test]
    fn high_refresh_has_a_dedicated_bitrate_budget() {
        let mode = Mode {
            width: 3200,
            height: 2136,
            fps: 144,
        };
        assert_eq!(bitrate(mode, Route::Usb), 64_000_000);
        assert_eq!(bitrate(mode, Route::Lan), 32_000_000);
        assert!(
            bitrate(
                Mode {
                    fps: 60,
                    width: 1920,
                    height: 1080
                },
                Route::Usb
            ) < 12_000_000
        );
    }
}

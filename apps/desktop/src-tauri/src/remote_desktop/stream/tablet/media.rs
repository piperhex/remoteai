//! One access unit per record. Never skip a reference frame at the sender.
//! A stalled receiver gets a fresh encoder and keyframe on the same display.
use super::{
    input::{Cursor, Input},
    wire::{self, Connection, Control, Hello},
    Failure, Mode, Route, Status,
};
use crate::remote_desktop::{
    monitors::Monitor,
    stream::{codec::VideoCodec, encoder::Encoder, Profile},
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

async fn start(
    path: &Path,
    monitor: &Monitor,
    hello: &Hello,
    route: Route,
) -> Result<(Encoder, Profile, Vec<u8>), Failure> {
    let mode = hello.mode;
    for (allowed, codec) in [
        (hello.hevc, VideoCodec::H265),
        (hello.avc, VideoCodec::H264),
    ] {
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
        if let Ok((encoder, frame)) = Encoder::open(path, profile, monitor).await {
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
    };
    let (mut input, mut output) = tokio::io::split(&mut conn.socket);
    let (sender, receiver) = mpsc::channel(48);
    let mut pump = Pump {
        input: Input::start(display, mode),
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
                    let cursor = *self.input.cursor.borrow_and_update();
                    timeout(WRITE_LIMIT, send_cursor(output, cursor)).await??;
                }
                _ = timer.tick() => {
                    if self.stats.stalled(self.profile.fps) || encoder.power_changed() {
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
            } => {
                if let Some(rate) = hz.filter(|rate| (1.0..=1000.0).contains(rate)) {
                    self.stats.hz = Some(rate);
                }
                if !self.stats.ack(received, decoded) {
                    return Some(Exit::Retry);
                }
                if decoded > 0 && self.status.borrow().route.is_none() {
                    let mut status = Status::connected(self.route, self.mode);
                    status.refresh = self.refresh.take();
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
        self.status.send_modify(|status| {
            status.fps = ((s.sent - s.previous_sent) as f64 / seconds).round() as u32;
            status.decoded = Some((s.decoded - s.previous) as f64 / seconds);
            status.hz = s.hz;
            status.bitrate = (s.bytes as f64 * 8.0 / seconds) as u32;
            status.pending = pending as u32;
        });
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

async fn send_cursor(output: &mut (impl AsyncWrite + Unpin), (x, y): Cursor) -> io::Result<()> {
    let mut packet = [0u8; 12];
    packet[..4].copy_from_slice(&(-1i32).to_be_bytes());
    packet[4..8].copy_from_slice(&x.to_be_bytes());
    packet[8..].copy_from_slice(&y.to_be_bytes());
    output.write_all(&packet).await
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
    previous_sent: u64,
    hz: Option<f32>,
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
            previous_sent: 0,
            hz: None,
        }
    }

    fn sent(&mut self, bytes: usize) {
        self.sent += 1;
        self.bytes += bytes;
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

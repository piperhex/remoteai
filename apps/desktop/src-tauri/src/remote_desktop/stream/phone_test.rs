//! Opt-in, synthetic-only peer. The test driver owns signaling pipes and the dedicated Android fixture.
use super::{
    codec::VideoCodec,
    model::{IceServer, Profile},
    peer,
    rate_control::{RateController, SAMPLE_PERIOD},
    sample,
};
use serde_json::json;
use std::{
    env,
    io::BufRead,
    path::Path,
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};
use webrtc::peer_connection::{
    peer_connection_state::RTCPeerConnectionState, sdp::session_description::RTCSessionDescription,
};

const RATES: [u32; 14] = [
    200, 350, 500, 700, 900, 1200, 1500, 1800, 2200, 2700, 3400, 4500, 6000, 8000,
];
const LARGE_RATES: [u32; 10] = [350, 700, 1200, 1800, 2700, 3400, 4500, 6000, 8000, 12000];
const RELAY: &str = "turn:127.0.0.1:33479?transport=tcp";

struct Pattern {
    width: u32,
    fps: u32,
    kbps: u32,
    frames: Vec<Vec<u8>>,
    index: usize,
}

impl Pattern {
    fn new(width: u32, fps: u32, kbps: u32) -> Self {
        let root = env::var("RTC_PHONE_PATTERNS").unwrap();
        let path = Path::new(&root).join(format!("{width}-{fps}-{kbps}.h264"));
        let data = std::fs::read(path).unwrap();
        let mut starts: Vec<_> = data
            .windows(5)
            .enumerate()
            .filter_map(|(i, w)| (w == [0, 0, 0, 1, 9]).then_some(i))
            .collect();
        starts.push(data.len());
        assert_eq!(starts.len(), fps as usize * 2 + 1);
        let frames = starts
            .windows(2)
            .map(|pair| data[pair[0]..pair[1]].to_vec())
            .collect();
        Self {
            width,
            fps,
            kbps,
            frames,
            index: 0,
        }
    }

    fn next(&mut self, profile: Profile, refresh: bool) -> Vec<u8> {
        // Match the requested bytes per frame when pacing at a lower frequency than the source.
        let budget = profile.bitrate * self.fps / profile.fps / 1000;
        let rates: &[u32] = if profile.width > 1920 {
            &LARGE_RATES
        } else {
            &RATES
        };
        let kbps = *rates
            .iter()
            .min_by_key(|rate| rate.abs_diff(budget))
            .unwrap();
        if kbps != self.kbps || self.width != profile.width {
            *self = Self::new(profile.width, self.fps, kbps);
        }
        if refresh {
            self.index = 0;
        }
        let data = self.frames[self.index].clone();
        self.index = (self.index + 1) % self.frames.len();
        data
    }
}

async fn negotiate() -> peer::Peer {
    let ice = env::var("RTC_FIXTURE_ICE").unwrap_or_else(|_| "[]".into());
    let servers: Vec<IceServer> = serde_json::from_str(&ice).unwrap();
    let peer = if servers.is_empty() {
        peer::create_with_policy(vec![], false, false, VideoCodec::H264).await
    } else {
        assert!(servers.len() == 1 && servers[0].urls == [RELAY] && !servers[0].native_media);
        peer::create_test_relay(servers).await
    }
    .unwrap();
    let pc = &peer.connection;
    let mut gathered = pc.gathering_complete_promise().await;
    pc.set_local_description(pc.create_offer(None).await.unwrap())
        .await
        .unwrap();
    gathered.recv().await;
    let offer = pc.local_description().await.unwrap();
    println!("PHONE {}", json!({"sdp":offer.sdp}));
    let mut raw = String::new();
    std::io::stdin().read_line(&mut raw).unwrap();
    let answer: String = serde_json::from_str(&raw).unwrap();
    pc.set_remote_description(RTCSessionDescription::answer(answer).unwrap())
        .await
        .unwrap();
    let start = Instant::now();
    while pc.connection_state() != RTCPeerConnectionState::Connected {
        assert!(start.elapsed() < Duration::from_secs(10));
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    peer
}

struct Sender {
    profile: Profile,
    rate: RateController,
    start: Instant,
    sampled: Instant,
    frames: u32,
    bytes: usize,
}

impl Sender {
    fn new(profile: Profile) -> Self {
        let start = Instant::now();
        Self {
            profile,
            rate: RateController::new(profile),
            start,
            sampled: start,
            frames: 0,
            bytes: 0,
        }
    }

    fn observe(&mut self, peer: &peer::Peer, kbps: u32) -> bool {
        let elapsed = self.sampled.elapsed();
        if elapsed < SAMPLE_PERIOD {
            return false;
        }
        let feedback = *peer.feedback.borrow();
        let delivery = peer.pacer.take_sample();
        let sent = (self.bytes as f64 * 8.0 / elapsed.as_secs_f64()) as u32;
        let next = self.rate.observe(feedback, sent, delivery);
        println!(
            "PHONE {}",
            json!({
                "ms":self.start.elapsed().as_millis(),"rate":self.profile.bitrate,"fps":self.profile.fps,
                "width":self.profile.width,"pattern":kbps,"actual":sent,
                "sentFps":f64::from(self.frames)/elapsed.as_secs_f64(),
                "loss":feedback.loss.map(|v|v.value),"keyframes":feedback.keyframes,
                "rtt":feedback.rtt.map(|v|v.value.as_millis()),"repairs":delivery.repairs,
                "age":feedback.progress.map(|v|v.received_at.saturating_duration_since(v.value.sent).as_millis()),
                "pending":feedback.progress.map(|v|v.value.pending),
                "ack":feedback.progress.map(|v|v.value.bytes),
                "capacity":feedback.capacity.map(|v|v.value),
            })
        );
        self.sampled = Instant::now();
        self.bytes = 0;
        self.frames = 0;
        if let Some(profile) = next {
            self.profile = profile;
        }
        next.is_some()
    }
}

fn commands() -> mpsc::Receiver<String> {
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        for line in std::io::stdin().lock().lines().map_while(Result::ok) {
            if tx.send(line).is_err() {
                break;
            }
        }
    });
    rx
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "requires dedicated Android test APK, explicit ADB target and local driver"]
async fn stream_pattern() {
    let fps = env::var("RTC_PHONE_FPS").unwrap().parse().unwrap();
    let width = env::var("RTC_PHONE_WIDTH").unwrap().parse().unwrap();
    assert!(matches!(fps, 60 | 120) && matches!(width, 1920 | 2560));
    let mut pattern = Pattern::new(width, fps, if width == 2560 { 12000 } else { 8000 });
    let peer = negotiate().await;
    let commands = commands();
    let profile = Profile {
        width,
        fps,
        bitrate: pattern.kbps * 1000,
        codec: VideoCodec::H264,
        adaptive_resolution: false,
        adaptive_fps: false,
    };
    let mut state = Sender::new(profile);
    let mut previous = Instant::now();
    let mut deadline = previous;
    let mut keyframes = 0;
    let stop = previous + Duration::from_secs(75);
    while Instant::now() < stop {
        match commands.try_recv() {
            Ok(action) if action == "limit" => {
                state = Sender::new(Profile {
                    width: 1920,
                    bitrate: 8_000_000,
                    ..profile
                });
            }
            Err(mpsc::TryRecvError::Empty) => (),
            _ => break,
        }
        let requests = peer.feedback.borrow().keyframes;
        let refresh = state.observe(&peer, pattern.kbps) || keyframes != requests;
        keyframes = requests;
        let frame = pattern.next(state.profile, refresh);
        peer.pacer.set_rate(state.profile.bitrate, frame.len());
        let bytes = frame.len();
        state.bytes += bytes;
        let now = Instant::now();
        sample::write_frame(&peer.video, frame, now - previous)
            .await
            .unwrap();
        state.frames += 1;
        if let Some(next) = state.rate.startup_frame(bytes) {
            state.profile = next;
        }
        previous = now;
        deadline = (deadline + Duration::from_secs_f64(1.0 / f64::from(state.profile.fps)))
            .max(Instant::now());
        thread::sleep(deadline.saturating_duration_since(Instant::now()));
    }
    peer.connection.close().await.unwrap();
}

//! Replay motion through the real sender, WebRTC, RTCP and controller. Frame
//! payloads contain only synthetic bytes. No screen capture or live account.
use super::{
    model::Profile,
    rate_control::{RateController, SAMPLE_PERIOD},
    Host, Track,
};
use std::time::{Duration, Instant};

const TARGET: Profile = Profile {
    width: 2560,
    fps: 60,
    bitrate: 12_000_000,
    adaptive_fps: true,
    adaptive_resolution: true,
    codec: super::model::VideoCodec::H264,
};

pub(super) fn scroll_active(time: Duration) -> bool {
    time.as_secs().is_multiple_of(4)
}

#[derive(serde::Deserialize)]
struct Pattern {
    fps: u32,
    bitrate: u32,
    lengths: Vec<usize>,
}

#[derive(Default)]
struct Patterns {
    data: Vec<Pattern>,
    frame: usize,
}

impl Patterns {
    fn load() -> Self {
        let Some(path) = std::env::var_os("RTC_TEXT_SIZES") else {
            return Self::default();
        };
        let data = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        Self { data, frame: 0 }
    }

    fn size(&mut self, profile: Profile, key: bool) -> usize {
        let Some(pattern) = self.data.iter().min_by_key(|p| {
            p.bitrate.abs_diff(profile.bitrate) + p.fps.abs_diff(profile.fps) * 100_000
        }) else {
            let budget = (profile.bitrate / 8 / profile.fps) as usize;
            return budget * if key { 6 } else { 1 };
        };
        if key {
            self.frame = 0;
        }
        let size = pattern.lengths[self.frame];
        self.frame = (self.frame + 1) % pattern.lengths.len();
        assert!((22..=8 * 1024 * 1024).contains(&size));
        size
    }
}

struct Run {
    patterns: Patterns,
    origin: Instant,
    sampled: Instant,
    rate: RateController,
    profile: Profile,
    key: bool,
    frames: usize,
    moving: usize,
    low: usize,
    cold: usize,
}

impl Run {
    fn change(&mut self, next: Profile) {
        self.cold += usize::from(next.bitrate == 1_800_000);
        self.profile = next;
        self.key = true;
        println!(
            "TARGET {} {} {} {}",
            self.origin.elapsed().as_millis(),
            next.bitrate,
            next.fps,
            next.width
        );
    }

    fn sample(&mut self, host: &Host, track: &Track) {
        let elapsed = self.sampled.elapsed();
        if elapsed < SAMPLE_PERIOD {
            return;
        }
        self.sampled = Instant::now();
        let report = *track.reports.borrow();
        let delivery = host.pacer.take_sample();
        let sent = delivery.bitrate(elapsed);
        let next = self.rate.observe(report, sent, delivery);
        println!(
            "SAMPLE {}",
            serde_json::json!({
                "ms":self.origin.elapsed().as_millis(), "actual":sent, "target":self.profile.bitrate,
                "fps":self.profile.fps, "sent":delivery.frames, "repairs":delivery.repairs,
                "loss":report.loss.map(|r|r.value), "pending":report.progress.map(|r|r.value.pending),
                "age":report.progress.map(|r|r.received_at.saturating_duration_since(r.value.sent).as_millis()),
                "write":delivery.peak_write.as_millis(), "peak":delivery.peak_frame.as_millis(),
            })
        );
        if let Some(next) = next {
            self.change(next);
        } else if self.rate.take_refresh(report) {
            self.key = true;
        }
    }

    fn frame(&mut self, moving: bool) -> (usize, bool) {
        let key = std::mem::take(&mut self.key);
        self.frames += 1;
        if moving {
            self.moving += 1;
            self.low += usize::from(self.profile.bitrate <= 2_000_000);
        }
        (self.patterns.size(self.profile, key), key)
    }
}

pub(super) async fn transmit(
    host: &Host,
    track: &Track,
    origin: Instant,
    scenario: &str,
) -> (Duration, usize) {
    let seconds = match scenario {
        "steady" => 23,
        "scroll" => 26,
        _ => panic!("unsupported motion pattern"),
    };
    let mut run = Run {
        patterns: Patterns::load(),
        origin,
        sampled: origin,
        rate: RateController::new(TARGET),
        profile: TARGET,
        key: true,
        frames: 0,
        moving: 0,
        low: 0,
        cold: 0,
    };
    let mut previous = origin;
    let mut requests = 0;
    while origin.elapsed() < Duration::from_secs(seconds) {
        let latest = track.reports.borrow().keyframes;
        run.key |= latest != requests;
        requests = latest;
        run.sample(host, track);
        let moving = scenario == "steady" || scroll_active(origin.elapsed());
        if !moving && !run.key {
            tokio::time::sleep(Duration::from_millis(5)).await;
            continue;
        }
        let now = Instant::now();
        let frame = run.frame(moving);
        host.pacer.set_rate(run.profile.bitrate, frame.0);
        super::write(&track.video, origin, now - previous, frame).await;
        if let Some(next) = run.rate.startup_frame(frame.0) {
            run.change(next);
        }
        previous = now;
        let wait =
            Duration::from_secs_f64(1.0 / f64::from(run.profile.fps)).saturating_sub(now.elapsed());
        tokio::task::spawn_blocking(move || std::thread::sleep(wait))
            .await
            .unwrap();
    }
    println!(
        "MOTION frames={} low={} cold={}",
        run.moving, run.low, run.cold
    );
    (origin.elapsed(), run.frames)
}

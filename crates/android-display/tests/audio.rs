//! Two applications deliberately play concurrently. The selected UID must dominate each captured block.
use remoteai_android_display::{Codec, Config, Manager, Reader, Reply, Request, Tab};
use std::f64::consts::TAU;
use std::time::{Duration, Instant};

fn open(host: &Manager, serial: &str, package: &str) -> Tab {
    let config = Config {
        width: 480,
        height: 800,
        dpi: 200,
        fps: 24,
        bitrate: 1_000_000,
        fit: false,
        computer_input: false,
        codec: Codec::H264,
    };
    let Reply::Tab(tab) = host
        .request(Request::Open {
            serial: serial.into(),
            package: package.into(),
            config,
        })
        .unwrap()
    else {
        panic!("missing app")
    };
    assert!(tab.app.audio);
    tab
}

fn amplitude(pcm: &[u8], frequency: f64) -> f64 {
    let mut x = 0.0;
    let mut y = 0.0;
    let (samples, remainder) = pcm.as_chunks::<4>();
    assert!(
        !samples.is_empty() && remainder.is_empty(),
        "invalid stereo PCM block"
    );
    for (index, sample) in samples.iter().enumerate() {
        let value = i16::from_le_bytes([sample[0], sample[1]]) as f64;
        let phase = TAU * frequency * index as f64 / 48000.0;
        x += phase.cos() * value;
        y += phase.sin() * value;
    }
    x.hypot(y) / samples.len() as f64
}

fn capture(host: &Manager, tab: &Tab, expected: f64, other: f64) {
    let id = tab.id;
    let Reply::Viewer { binding } = host.request(Request::Attach { id, audio: true }).unwrap()
    else {
        panic!("no binding")
    };
    let mut pending = Vec::new();
    let deadline = Instant::now() + Duration::from_secs(10);
    let mut blocks = 0;
    let mut sequence = 0;
    let mut measured = 0;
    let (mut max_signal, mut max_noise) = (0.0f64, 0.0f64);
    while Instant::now() < deadline && blocks < 10 {
        sequence += 1;
        let data = host
            .read(Reader {
                id,
                binding,
                sequence,
            })
            .unwrap();
        if data[0] != 0 {
            pending.clear();
        }
        pending.extend_from_slice(&data[1..]);
        while pending.len() >= 17 {
            let size = u32::from_be_bytes(pending[1..5].try_into().unwrap()) as usize;
            if pending.len() < 17 + size {
                break;
            }
            assert_ne!(pending[0], 4, "platform rejected UID audio capture");
            if pending[0] == 3 {
                let pcm = &pending[17..17 + size];
                let signal = amplitude(pcm, expected);
                let noise = amplitude(pcm, other);
                measured += 1;
                max_signal = max_signal.max(signal);
                max_noise = max_noise.max(noise);
                if signal > 3.0 && signal > 30.0 * noise {
                    blocks += 1;
                    if blocks == 10 {
                        println!("{expected} Hz: {signal:.2}, other UID: {noise:.2}");
                    }
                } else {
                    blocks = 0;
                }
            }
            pending.drain(..17 + size);
        }
    }
    host.request(Request::Detach { id, binding }).unwrap();
    println!("{measured} blocks, peak signal: {max_signal:.2}, cross-talk: {max_noise:.2}");
    assert!(blocks >= 10, "no isolated test signal at {expected} Hz");
}

#[test]
#[ignore = "use scripts/test-audio.mjs on an isolated Android 13+ emulator"]
fn switching_views_never_plays_a_second_uid() {
    let serial = std::env::var("REMOTEAI_ANDROID_EMULATOR").unwrap();
    assert!(serial.starts_with("emulator-"));
    let host = Manager::default();
    let Reply::Apps(page) = host
        .request(Request::Apps {
            serial: serial.clone(),
            offset: 0,
            refresh: false,
        })
        .unwrap()
    else {
        panic!("missing app catalog");
    };
    for app in page
        .apps
        .iter()
        .filter(|app| app.package == "com.android.settings")
    {
        assert!(!app.audio, "system UIDs must never enable playback capture");
    }
    let low = open(&host, &serial, "ai.remote.display.test.low");
    let high = open(&host, &serial, "ai.remote.display.test.high");
    assert_ne!(low.display_id, high.display_id);
    capture(&host, &low, 450.0, 950.0);
    capture(&host, &high, 950.0, 450.0);
    capture(&host, &low, 450.0, 950.0);
    host.shutdown();
}

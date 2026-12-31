//! Synthetic encrypted video and SCTP echo, never a screen capture. Only accept loopback test servers.
use super::{
    model::{Configuration, Event, IceServer},
    peer::Peer,
    turn_transport,
};
use bytes::Bytes;
use std::{
    env,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::time::{sleep, timeout};
use webrtc::{
    api::{
        interceptor_registry::register_default_interceptors, media_engine::MediaEngine,
        setting_engine::SettingEngine, APIBuilder,
    },
    ice_transport::{ice_candidate_type::RTCIceCandidateType, ice_server::RTCIceServer},
    interceptor::registry::Registry,
    media::Sample,
    peer_connection::{
        configuration::RTCConfiguration, policy::ice_transport_policy::RTCIceTransportPolicy,
        RTCPeerConnection,
    },
    rtp_transceiver::rtp_codec::RTCRtpCodecCapability,
    track::track_local::track_local_static_sample::TrackLocalStaticSample,
};

#[path = "video_adaptive.rs"]
mod adaptive;
#[path = "video_delay.rs"]
mod delay;
#[path = "../../../src-tauri/src/remote_desktop/stream/feedback.rs"]
mod feedback;
#[path = "../../../src-tauri/src/remote_desktop/stream/video_profile.rs"]
mod model;
#[path = "../../../src-tauri/src/remote_desktop/stream/pacing.rs"]
mod pacing;
#[path = "../../../src-tauri/src/remote_desktop/stream/rate_control.rs"]
mod rate_control;

const FRAMES: usize = 360;
const BITRATE: u32 = 8_000_000;
const FRAME_TIME: Duration = Duration::from_micros(16_667);
const TAIL: Duration = Duration::from_millis(1800);

fn settings() -> SettingEngine {
    let mut settings = SettingEngine::default();
    settings.set_include_loopback_candidate(true);
    settings.set_ip_filter(Box::new(|ip| ip.is_loopback()));
    settings.set_network_types(vec![webrtc::ice::network_type::NetworkType::Udp4]);
    settings
}

struct Host {
    rtc: RTCPeerConnection,
    pacer: pacing::Pacer,
    _transports: turn_transport::Transports,
}

async fn sender(servers: &[IceServer], paced: bool) -> Host {
    let mut media = MediaEngine::default();
    media.register_default_codecs().unwrap();
    let pacer = pacing::Pacer::default();
    let mut registry = Registry::new();
    if paced {
        registry.add(Box::new(pacer.clone()));
    }
    let registry = register_default_interceptors(registry, &mut media).unwrap();
    let api = APIBuilder::new()
        .with_setting_engine(settings())
        .with_media_engine(media)
        .with_interceptor_registry(registry)
        .build();
    let mut ice_servers: Vec<_> = servers
        .iter()
        .map(|server| RTCIceServer {
            urls: server.urls.clone(),
            username: server.username.clone(),
            credential: server.credential.clone(),
        })
        .collect();
    let transports = turn_transport::prepare(&mut ice_servers).await.unwrap();
    let policy = if servers.is_empty() {
        RTCIceTransportPolicy::All
    } else {
        RTCIceTransportPolicy::Relay
    };
    let rtc = api
        .new_peer_connection(RTCConfiguration {
            ice_servers,
            ice_transport_policy: policy,
            ..Default::default()
        })
        .await
        .unwrap();
    Host {
        rtc,
        pacer,
        _transports: transports,
    }
}

async fn connect(host: &RTCPeerConnection, viewer: &Peer, relay: bool) -> String {
    let mut gathered = host.gathering_complete_promise().await;
    host.set_local_description(host.create_offer(None).await.unwrap())
        .await
        .unwrap();
    gathered.recv().await;
    viewer
        .rtc
        .set_remote_description(host.local_description().await.unwrap())
        .await
        .unwrap();
    let mut gathered = viewer.rtc.gathering_complete_promise().await;
    viewer
        .rtc
        .set_local_description(viewer.rtc.create_answer(None).await.unwrap())
        .await
        .unwrap();
    gathered.recv().await;
    host.set_remote_description(viewer.rtc.local_description().await.unwrap())
        .await
        .unwrap();
    let key = loop {
        if let Some(key) = viewer
            .poll()
            .await
            .unwrap()
            .into_iter()
            .find_map(|e| match e {
                Event::Open { key } => Some(key),
                _ => None,
            })
        {
            break key;
        }
    };
    let pair = host
        .sctp()
        .transport()
        .ice_transport()
        .get_selected_candidate_pair()
        .await
        .unwrap();
    let expected = if relay {
        RTCIceCandidateType::Relay
    } else {
        RTCIceCandidateType::Host
    };
    assert_eq!(pair.local.typ, expected);
    assert_eq!(pair.remote.typ, expected);
    println!("selected {:?}/{:?}", pair.local.typ, pair.remote.typ);
    key
}

struct Track {
    video: Arc<TrackLocalStaticSample>,
    reports: tokio::sync::watch::Receiver<feedback::Feedback>,
}

async fn track(host: &Host) -> Track {
    let video = Arc::new(TrackLocalStaticSample::new(
        RTCRtpCodecCapability {
            mime_type: "video/H264".into(),
            clock_rate: 90000,
            sdp_fmtp_line: "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f"
                .into(),
            ..Default::default()
        },
        "video".into(),
        "pattern".into(),
    ));
    let sender = host.rtc.add_track(video.clone()).await.unwrap();
    let ssrc = sender.get_parameters().await.encodings[0].ssrc;
    let reports = feedback::listen(sender, ssrc, host.pacer.clone());
    Track { video, reports }
}

async fn transmit(host: &Host, track: &Track, origin: Instant) -> (Duration, usize) {
    if let Ok(scenario) = env::var("RTC_ADAPTIVE") {
        return adaptive::transmit(host, track, origin, &scenario).await;
    }
    let mut previous = origin;
    for index in 0..FRAMES {
        if index > 0 {
            let wait = FRAME_TIME.saturating_sub(previous.elapsed());
            if !wait.is_zero() {
                tokio::task::spawn_blocking(move || std::thread::sleep(wait))
                    .await
                    .unwrap();
            }
        }
        let now = Instant::now();
        let key = index % 120 == 0;
        let size = (BITRATE as usize / 8 / 60) * if key { 6 } else { 1 };
        host.pacer.set_rate(BITRATE, size);
        write(&track.video, origin, now - previous, (size, key)).await;
        previous = now;
    }
    (origin.elapsed(), FRAMES)
}

async fn write(
    video: &TrackLocalStaticSample,
    origin: Instant,
    duration: Duration,
    (size, key): (usize, bool),
) {
    let mut data = vec![55; size];
    data[..5].copy_from_slice(&[0, 0, 0, 1, if key { 0x65 } else { 0x41 }]);
    let sent = origin.elapsed().as_micros() as u64;
    data[5] = 0x80;
    data[6..22].copy_from_slice(format!("{sent:016}").as_bytes());
    for sample in [
        Sample {
            duration,
            ..Default::default()
        },
        Sample {
            data: Bytes::from(data),
            ..Default::default()
        },
    ] {
        video.write_sample(&sample).await.unwrap();
    }
}

#[derive(Default)]
struct Metrics {
    latencies: Vec<u64>,
    times: Vec<u64>,
    sent_at: Vec<u64>,
    controls: Vec<u64>,
}

fn read_batch(mut batch: &[u8], origin: Instant, metrics: &mut Metrics) {
    while !batch.is_empty() {
        let header = u32::from_be_bytes(batch[..4].try_into().unwrap()) as usize;
        let bytes = u32::from_be_bytes(batch[4..8].try_into().unwrap()) as usize;
        let payload = &batch[8 + header..][..bytes];
        let sent = std::str::from_utf8(&payload[6..22])
            .unwrap()
            .parse::<u64>()
            .unwrap();
        let now = origin.elapsed().as_micros() as u64;
        metrics.latencies.push(now - sent);
        metrics.times.push(now);
        metrics.sent_at.push(sent);
        batch = &batch[8 + header + bytes..];
    }
}

async fn collect(viewer: &Peer, key: &str, origin: Instant, metrics: &mut Metrics) {
    let channel = viewer.channel(key).await.unwrap();
    loop {
        for event in viewer.poll().await.unwrap() {
            match event {
                Event::Text { text, .. } => channel.send(text.into(), true).await.unwrap(),
                Event::BinaryReady => loop {
                    let batch = viewer.receive_binary().await.unwrap();
                    if batch.is_empty() {
                        break;
                    }
                    read_batch(&batch, origin, metrics);
                },
                Event::Closed => panic!("unexpected close"),
                _ => {}
            }
        }
    }
}

fn report(metrics: &mut Metrics, elapsed: Duration, sent: usize) {
    if env::var("RTC_ADAPTIVE").as_deref() == Ok("scroll") {
        // Measure adjacent deliveries within the same moving second. The 3 s
        // pauses and one-shot still refreshes belong only in the full gaps.
        let mut longest = 0;
        let mut stalls = 0;
        for (tx, rx) in metrics.sent_at.windows(2).zip(metrics.times.windows(2)) {
            let first = Duration::from_micros(tx[0]);
            if adaptive::scroll_active(first)
                && first.as_secs() == Duration::from_micros(tx[1]).as_secs()
            {
                let gap = rx[1] - rx[0];
                longest = longest.max(gap);
                stalls += usize::from(gap > 250_000);
            }
        }
        println!(
            "ACTIVE max_ms={:.1} gaps250={stalls}",
            longest as f64 / 1000.
        );
    }
    let mut times = vec![0];
    times.append(&mut metrics.times);
    times.push(
        times
            .last()
            .copied()
            .unwrap()
            .max(elapsed.as_micros() as u64),
    );
    let gaps: Vec<_> = times.windows(2).map(|p| p[1] - p[0]).collect();
    let p95 = |values: &mut Vec<u64>| {
        values.sort_unstable();
        values[values.len() * 95 / 100] as f64 / 1000.
    };
    let received = metrics.latencies.len();
    assert!(received > 0 && !metrics.controls.is_empty());
    println!(
        "frames={received}/{sent} elapsed={:.2}s fps={:.1} p95_ms={:.1} \
        gap_max_ms={:.1} gaps250={} echo={} rtt95_ms={:.1}",
        elapsed.as_secs_f64(),
        received as f64 / elapsed.as_secs_f64(),
        p95(&mut metrics.latencies),
        *gaps.iter().max().unwrap() as f64 / 1000.,
        gaps.iter().filter(|v| **v > 250_000).count(),
        metrics.controls.len(),
        p95(&mut metrics.controls)
    );
}

fn loopback_servers() -> Vec<IceServer> {
    let servers: Vec<IceServer> =
        serde_json::from_str(&env::var("CSW_NATIVE_TEST_ICE").unwrap_or("[]".into())).unwrap();
    for server in &servers {
        assert!(server.urls.iter().all(|u| matches!(
            u.as_str(),
            "turn:127.0.0.1:33479?transport=udp"
                | "turn:127.0.0.1:33479?transport=tcp"
                | "turns:127.0.0.1:33480?transport=tcp"
                | "turn:127.0.0.1:33481?transport=udp"
                | "turn:127.0.0.1:33481?transport=tcp"
                | "turns:127.0.0.1:33482?transport=tcp"
        )));
    }
    servers
}

async fn run() {
    let servers = loopback_servers();
    let relay = !servers.is_empty();
    let mut host_servers = servers.clone();
    let delay = delay::install(&mut host_servers).await;
    let host = sender(&host_servers, env::var_os("UNPACED_TEST").is_none()).await;
    let video = track(&host).await;
    let control = host
        .rtc
        .create_data_channel("remote-desktop-controls", None)
        .await
        .unwrap();
    let viewer = Peer::configured(
        Configuration {
            ice_servers: servers,
            relay_only: relay,
            receive_media: true,
        },
        settings(),
    )
    .await
    .unwrap();
    let key = connect(&host.rtc, &viewer, relay).await;
    measure(&host, &viewer, (&video, &control), &key).await;
    viewer.close().await;
    host.rtc.close().await.unwrap();
    if let Some(task) = delay {
        task.abort();
        assert!(task.await.unwrap_err().is_cancelled());
    }
}

async fn measure(
    host: &Host,
    viewer: &Peer,
    (video, control): (&Track, &Arc<webrtc::data_channel::RTCDataChannel>),
    key: &str,
) {
    let control = control.clone();
    let origin = Instant::now();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    control.on_message(Box::new(move |msg| {
        let sent = std::str::from_utf8(&msg.data)
            .unwrap()
            .parse::<u64>()
            .unwrap();
        let _ = tx.send(origin.elapsed().as_micros() as u64 - sent);
        Box::pin(async {})
    }));
    let pings = tokio::spawn(async move {
        for _ in 0..60 {
            control
                .send_text(origin.elapsed().as_micros().to_string())
                .await
                .unwrap();
            sleep(Duration::from_millis(100)).await;
        }
    });
    let mut metrics = Metrics::default();
    let (elapsed, sent) = tokio::select! {
        duration = async { let elapsed = transmit(host, video, origin).await; sleep(TAIL).await; elapsed } => duration,
        _ = collect(viewer, key, origin, &mut metrics) => unreachable!()
    };
    pings.await.unwrap();
    while let Ok(value) = rx.try_recv() {
        metrics.controls.push(value);
    }
    report(&mut metrics, elapsed, sent);
    let mut delivery = pacing::Delivery::default();
    delivery.merge(host.pacer.take_sample());
    println!("delivery={delivery:?} inbound={}", viewer.media.stats());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "Isolated 360-frame direct or metered loopback TURN run"]
async fn desktop_video_transport() {
    timeout(Duration::from_secs(60), run())
        .await
        .expect("loopback RTC timed out");
}

use super::super::{DesktopError, DesktopInput, Result};
use super::{encoder::Encoder, model::StreamStats, native::Stream, pacing::Delivery};
use std::{
    path::PathBuf,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::sync::mpsc;

const REPORT_INTERVAL: Duration = Duration::from_secs(2);

struct Progress {
    started: Instant,
    sampled: Instant,
    report_due: Instant,
    delivery: Delivery,
    sequence: u32,
    rate: super::rate_control::RateController,
}

impl Progress {
    fn reset(&mut self) {
        self.started = Instant::now();
        self.sampled = self.started;
        self.delivery = Delivery::default();
    }

    fn observe(&mut self, stream: &Stream) -> Option<super::model::Profile> {
        let peer = stream.peer.borrow();
        let delivery = peer.pacer.take_sample();
        self.delivery.merge(delivery);
        let bitrate = delivery.bitrate(self.sampled.elapsed());
        self.sampled = Instant::now();
        let feedback = *peer.feedback.borrow();
        self.rate.observe(feedback, bitrate, delivery)
    }
}

pub(super) async fn run(
    stream: Arc<Stream>,
    path: PathBuf,
    mut encoder: Encoder,
    mut privacy: mpsc::Receiver<super::privacy::Change>,
) {
    let result = video(&stream, path, &mut encoder, &mut privacy).await;
    if let Err(error) = result {
        eprintln!("desktop video stopped: {error}");
        super::failure::notify(&stream, error).await;
    }
    encoder.stop().await;
    stream.close().await;
    let id = stream.id.clone();
    match tauri::async_runtime::spawn_blocking(move || super::super::close(&id)).await {
        Ok(Ok(())) => {}
        Ok(Err(error)) => eprintln!("desktop input cleanup: {error}"),
        Err(error) => eprintln!("desktop input cleanup worker: {error}"),
    }
}

pub(super) async fn wait_connected(stream: &Stream) -> Result<()> {
    let mut connected = stream.connected.subscribe();
    let mut cancel = stream.cancel.subscribe();
    let mut lease = tokio::time::interval(Duration::from_secs(2));
    let timeout = tokio::time::sleep(Duration::from_secs(25));
    tokio::pin!(timeout);
    while !*connected.borrow() {
        if *cancel.borrow() {
            return Err(DesktopError::Expired);
        }
        tokio::select! {
            _ = connected.changed() => {},
            _ = cancel.changed() => return Err(DesktopError::Expired),
            _ = &mut timeout => return Err(DesktopError::Expired),
            _ = lease.tick() => maintain_access(stream).await?,
        }
    }
    stream.heartbeat.send_replace(Instant::now());
    Ok(())
}

async fn video(
    stream: &Arc<Stream>,
    path: PathBuf,
    encoder: &mut Encoder,
    privacy: &mut mpsc::Receiver<super::privacy::Change>,
) -> Result<()> {
    // ICE negotiation can take seconds. Discard the probe process so it cannot build a stale frame backlog.
    encoder.stop().await;
    wait_connected(stream).await?;
    let mut cancel = stream.cancel.subscribe();
    let mut settings = stream.profile.subscribe();
    let mut peers = stream.peer.subscribe();
    let mut feedback = peers.borrow().feedback.clone();
    let mut keyframe_version = 0;
    let mut interval = tokio::time::interval(super::rate_control::SAMPLE_PERIOD);
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    interval.tick().await;
    let mut progress = Progress {
        started: Instant::now(),
        sampled: Instant::now(),
        report_due: Instant::now() + REPORT_INTERVAL,
        delivery: Delivery::default(),
        // Several displays can share a chat session. Start each stream at an
        // independent number without putting any display identity on the wire.
        sequence: uuid::Uuid::new_v4().as_u128() as u32,
        rate: super::rate_control::RateController::new(*settings.borrow()),
    };
    let profile = *settings.borrow();
    reconfigure(stream, &path, encoder, profile).await?;
    loop {
        if *cancel.borrow() {
            return Ok(());
        }
        tokio::select! {
            _ = cancel.changed() => return Ok(()),
            Some(change) = privacy.recv() => {
                super::privacy::apply(stream, &path, encoder, change).await?;
                progress.reset();
            },
            _ = peers.changed() => {
                feedback = peers.borrow_and_update().feedback.clone();
                let restore = progress.rate.reset_network();
                progress.reset();
                keyframe_version = feedback.borrow().keyframes;
                peers.borrow().pacer.take_sample();
                if let Some(profile) = restore {
                    reconfigure(stream, &path, encoder, profile).await?;
                } else {
                    encoder.request_keyframe().await?;
                }
            },
            changed = feedback.changed() => {
                if changed.is_err() {
                    let failed = Arc::clone(&peers.borrow());
                    if !peers.has_changed().unwrap_or(false)
                        && !super::relay::recover(stream, &failed).await { return Err(DesktopError::Platform); }
                    // Consume the peer change in its own branch, including the route reset and IDR.
                    continue;
                }
                let requested = feedback.borrow_and_update().keyframes;
                if requested != keyframe_version {
                    if let Err(error) = encoder.request_keyframe().await {
                        if !super::capture_recovery::desktop_switch_recovery() { return Err(error); }
                        // The helper may have exited during a desktop switch; stdout recovery reopens it below.
                    }
                    keyframe_version = requested;
                }
            },
            _ = settings.changed() => {
                let profile = *settings.borrow_and_update();
                reconfigure(stream, &path, encoder, profile).await?;
                progress.rate = super::rate_control::RateController::new(profile);
                progress.reset();
            },
            frame = encoder.next() => {
                let frame = match frame {
                    Ok(frame) => frame,
                    #[cfg(windows)]
                    Err(_) if encoder.power_changed() => {
                        let profile = *settings.borrow();
                        super::capture_recovery::power_transition(stream, &path, encoder, profile).await?
                    },
                    Err(error) if super::capture_recovery::desktop_switch_recovery() => {
                        eprintln!("desktop capture restarting: {error}");
                        let profile = *settings.borrow();
                        super::capture_recovery::reopen(stream, &path, encoder, profile).await?
                    },
                    Err(error) => return Err(error),
                };
                let bytes = frame.len();
                send_frame(stream, frame, encoder.bitrate).await?;
                // Only Windows has a legacy FFmpeg fallback. Restarting it for
                // every probe would cost more latency than the probe saves.
                #[cfg(windows)]
                if !encoder.controllable() {
                    continue;
                }
                if let Some(profile) = progress.rate.startup_frame(bytes) {
                    reconfigure(stream, &path, encoder, profile).await?;
                }
            },
            _ = interval.tick() => {
                monitor(stream, &path, encoder, &mut progress).await?;
            },
        }
    }
}

async fn reconfigure(
    stream: &Stream,
    path: &std::path::Path,
    encoder: &mut Encoder,
    profile: super::model::Profile,
) -> Result<()> {
    #[cfg(windows)]
    if encoder.power_changed() {
        let first =
            super::capture_recovery::power_transition(stream, path, encoder, profile).await?;
        return send_frame(stream, first, encoder.bitrate).await;
    }
    match encoder.update(profile).await {
        Ok(true) => return Ok(()),
        Err(error) if !super::capture_recovery::desktop_switch_recovery() => return Err(error),
        _ => {}
    }
    encoder.stop().await;
    let display = stream.display.borrow().clone();
    let opened = Encoder::open(path, profile, &display).await;
    let (next, first) = match opened {
        Ok(opened) => opened,
        Err(_) if super::capture_recovery::desktop_switch_recovery() => {
            let first = super::capture_recovery::reopen(stream, path, encoder, profile).await?;
            return send_frame(stream, first, encoder.bitrate).await;
        }
        Err(error) => return Err(error),
    };
    *encoder = next;
    send_frame(stream, first, encoder.bitrate).await
}

async fn monitor(
    stream: &Stream,
    path: &std::path::Path,
    encoder: &mut Encoder,
    progress: &mut Progress,
) -> Result<()> {
    let next = progress.observe(stream);
    if Instant::now() >= progress.report_due {
        maintain_access(stream).await?;
        progress.sequence = progress.sequence.wrapping_add(1);
        report(stream, encoder, progress).await?;
        progress.reset();
        progress.report_due = progress.started + REPORT_INTERVAL;
    }
    #[cfg(windows)]
    if encoder.power_changed() {
        let profile = *stream.profile.borrow();
        reconfigure(stream, path, encoder, profile).await?;
    }
    if let Some(profile) = next {
        reconfigure(stream, path, encoder, profile).await?;
    } else {
        let feedback = *stream.peer.borrow().feedback.borrow();
        if progress.rate.take_refresh(feedback) {
            encoder.request_keyframe().await?;
        }
    }
    Ok(())
}

async fn maintain_access(stream: &Stream) -> Result<()> {
    #[cfg(windows)]
    tauri::async_runtime::spawn_blocking(super::super::session_access::check)
        .await
        .map_err(|_| DesktopError::Platform)??;
    stream.keep_alive().await
}

pub(super) async fn send_frame(stream: &Stream, data: Vec<u8>, bitrate: u32) -> Result<()> {
    let duration = {
        let mut previous = stream.last_frame.lock().await;
        let now = Instant::now();
        let elapsed = now.duration_since(*previous);
        *previous = now;
        elapsed
    };
    // A slow sender must not build an unbounded queue of stale desktop frames.
    let active = Arc::clone(&stream.peer.borrow());
    let result = tokio::time::timeout(
        Duration::from_millis(250),
        super::direct::write(stream, data, duration, Some(bitrate)),
    )
    .await
    .map_err(|_| DesktopError::Platform)
    .and_then(|result| result);
    if result.is_err() && super::relay::recover(stream, &active).await {
        return Ok(());
    }
    result
}

fn sender_stats(
    progress: &Progress,
    elapsed: Duration,
    feedback: super::feedback::Feedback,
) -> super::model::VideoSenderStats {
    // Omit expired RR measurements instead of reporting a stale zero-loss path.
    let receipt = feedback
        .progress
        .filter(|r| r.received_at.elapsed() <= REPORT_INTERVAL);
    let delivery = progress.delivery;
    super::model::VideoSenderStats {
        sample: progress.sequence,
        duration_ms: elapsed.as_millis() as u64,
        sent_bps: delivery.bitrate(elapsed),
        min_target_bps: delivery.min_target_bps,
        packets: delivery.packets,
        repair_requests: delivery.repair_requests,
        repairs: delivery.repairs,
        peak_write_ms: delivery.peak_write.as_millis() as u64,
        peak_frame_ms: delivery.peak_frame.as_millis() as u64,
        rtt_ms: feedback
            .rtt
            .filter(|r| r.received_at.elapsed() <= REPORT_INTERVAL)
            .map(|r| r.value.as_millis() as u64),
        ack_lag_ms: receipt.map(|r| {
            r.received_at
                .saturating_duration_since(r.value.sent)
                .as_millis() as u64
        }),
        pending_bytes: receipt.map(|r| r.value.pending),
        loss_basis_points: feedback
            .loss
            .filter(|r| r.received_at.elapsed() <= REPORT_INTERVAL)
            .map(|r| (r.value * 10_000.0).round() as u32),
        capacity_bps: feedback
            .capacity
            .filter(|r| r.received_at.elapsed() <= REPORT_INTERVAL)
            .map(|r| r.value),
    }
}

async fn report(stream: &Stream, encoder: &Encoder, progress: &Progress) -> Result<()> {
    use super::model::Connection;
    use webrtc::ice_transport::ice_candidate_type::RTCIceCandidateType;
    let peer = Arc::clone(&stream.peer.borrow());
    let connection = peer
        .connection
        .sctp()
        .transport()
        .ice_transport()
        .get_selected_candidate_pair()
        .await
        .map(|pair| {
            if [pair.local.typ, pair.remote.typ].contains(&RTCIceCandidateType::Relay) {
                Connection::Relay
            } else {
                Connection::Direct
            }
        });
    let audio = Some(*stream.audio.lock().await);
    let ice = peer.ice.lock().await.clone();
    let elapsed = progress.started.elapsed();
    let stats = StreamStats {
        encoder: encoder.info(),
        fps: (progress.delivery.frames as f64 / elapsed.as_secs_f64()).round(),
        width: encoder.width,
        height: encoder.height,
        bitrate: encoder.bitrate,
        closed: false,
        connection,
        audio,
        video_sender: Some(sender_stats(progress, elapsed, *peer.feedback.borrow())),
        ice,
    };
    *stream.stats.lock().await = stats.clone();
    let mut message = serde_json::to_value(&stats).map_err(|_| DesktopError::Platform)?;
    message["kind"] = "stats".into();
    let sent = peer.controls.send_text(message.to_string()).await;
    if Arc::ptr_eq(&stream.peer.borrow(), &peer)
        && !(sent.is_err() && super::relay::recover(stream, &peer).await)
    {
        sent.map_err(|_| DesktopError::Platform)?;
    }
    Ok(())
}

pub(super) async fn inputs(
    stream: Arc<Stream>,
    mut inputs: mpsc::Receiver<bytes::Bytes>,
    clipboard: bool,
) {
    let mut cancel = stream.cancel.subscribe();
    loop {
        if *cancel.borrow() {
            return;
        }
        let message = tokio::select! {
            _ = cancel.changed() => return,
            message = inputs.recv() => { let Some(message) = message else { return; }; message },
        };
        let id = stream.id.clone();
        let result = tauri::async_runtime::spawn_blocking(move || apply_input(&id, &message)).await;
        let reply = match result {
            Ok(Ok(reply)) => reply,
            Ok(Err(DesktopError::Platform))
                if super::capture_recovery::desktop_switch_recovery() =>
            {
                // Windows may reject input while switching desktops. Do not replay a partially applied
                // keystroke; keep video/authorization alive so the next input can use the new desktop.
                continue;
            }
            Ok(Err(error)) => {
                super::failure::notify(&stream, error).await;
                stream.cancel.send_replace(true);
                return;
            }
            Err(error) => {
                eprintln!("desktop input worker: {error}");
                stream.cancel.send_replace(true);
                return;
            }
        };
        if let Some(reply) = reply {
            let peer = Arc::clone(&stream.peer.borrow());
            let channel = if clipboard {
                &peer.clipboard
            } else {
                &peer.controls
            };
            if channel.send_text(reply).await.is_err()
                && Arc::ptr_eq(&stream.peer.borrow(), &peer)
                && !super::relay::recover(&stream, &peer).await
            {
                stream.cancel.send_replace(true);
                return;
            }
        }
    }
}

fn apply_input(id: &str, data: &[u8]) -> Result<Option<String>> {
    let value: serde_json::Value =
        serde_json::from_slice(data).map_err(|_| DesktopError::Invalid)?;
    if value.get("kind").and_then(serde_json::Value::as_str) == Some("clipboard") {
        let message = serde_json::from_value(value).map_err(|_| DesktopError::Invalid)?;
        let reply = super::super::clipboard::handle(id, message);
        return serde_json::to_string(&reply)
            .map(Some)
            .map_err(|_| DesktopError::Platform);
    }
    let input: DesktopInput = serde_json::from_value(value).map_err(|_| DesktopError::Invalid)?;
    super::super::validation::input(&input)?;
    super::super::with_session(id, |session| {
        if !session.permissions.control {
            return Err(DesktopError::Denied);
        }
        session.input.apply(input, &session.display)
    })
    .map(|()| None)
}

//! One PLI loop per inbound video SSRC. Decoder, IPC and assembly loss share the same gate.
//! Re-request even when the sender's response is entirely lost and the desktop goes idle.
use super::{Media, Peer};
use std::{
    sync::{atomic::Ordering, Weak},
    time::Duration,
};
use tokio::{sync::watch, time::Instant};
use webrtc::rtcp::payload_feedbacks::picture_loss_indication::PictureLossIndication;

const MIN_INTERVAL: Duration = Duration::from_millis(350);
const MAX_INTERVAL: Duration = Duration::from_secs(2);

#[derive(Clone)]
pub(super) struct Recovery(watch::Sender<bool>);

impl Recovery {
    pub fn start(peer: Weak<Peer>, ssrc: u32) -> Self {
        let (sender, receiver) = watch::channel(false);
        tauri::async_runtime::spawn(retry(peer, ssrc, receiver));
        Self(sender)
    }

    pub fn request(&self, media: &Media) {
        if !self
            .0
            .send_if_modified(|pending| !std::mem::replace(pending, true))
        {
            media.pli_suppressed.fetch_add(1, Ordering::Relaxed);
        }
    }

    pub fn received(&self) {
        self.0.send_if_modified(|pending| std::mem::take(pending));
    }
}

async fn next_request(
    signal: &mut watch::Receiver<bool>,
    last: Option<Instant>,
    interval: &mut Duration,
) -> Option<()> {
    loop {
        // A complete picture and a new loss can both arrive during an RTCP write.
        if signal.has_changed().ok()? {
            *interval = MIN_INTERVAL;
        }
        signal.wait_for(|pending| *pending).await.ok()?;
        let Some(last) = last else { return Some(()) };
        tokio::select! {
            biased;
            changed = signal.changed() => {
                changed.ok()?;
                *interval = MIN_INTERVAL;
            }
            _ = tokio::time::sleep_until(last + *interval) => {
                *interval = (*interval * 2).min(MAX_INTERVAL);
                return Some(());
            }
        }
    }
}

async fn retry(peer: Weak<Peer>, media_ssrc: u32, mut signal: watch::Receiver<bool>) {
    let mut last = None;
    let mut interval = MIN_INTERVAL;
    while next_request(&mut signal, last, &mut interval)
        .await
        .is_some()
    {
        let Some(current) = peer.upgrade().filter(|peer| !peer.is_closed()) else {
            return;
        };
        let request = PictureLossIndication {
            sender_ssrc: 0,
            media_ssrc,
        };
        if current.rtc.write_rtcp(&[Box::new(request)]).await.is_ok() {
            current.media.pli_sent.fetch_add(1, Ordering::Relaxed);
        }
        last = Some(Instant::now());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn coalesces_requests_retries_after_idle_and_stops_on_keyframe() {
        let media = Media::default();
        let (sender, mut signal) = watch::channel(false);
        let recovery = Recovery(sender);
        for _ in 0..10 {
            recovery.request(&media);
        }
        assert_eq!(media.stats()["videoPliSuppressed"], 9);
        let mut delay = MIN_INTERVAL;
        assert_eq!(next_request(&mut signal, None, &mut delay).await, Some(()));
        let last = Some(Instant::now());
        let wait = next_request(&mut signal, last, &mut delay);
        assert!(tokio::time::timeout(Duration::from_millis(20), wait)
            .await
            .is_err());
        assert!(next_request(&mut signal, last, &mut delay).await.is_some());
        assert_eq!(delay, MIN_INTERVAL * 2);
        recovery.received();
        let wait = next_request(&mut signal, None, &mut delay);
        assert!(tokio::time::timeout(Duration::from_millis(20), wait)
            .await
            .is_err());
    }
}

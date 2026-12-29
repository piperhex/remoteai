//! A PC may explicitly request 144 Hz on a supported USB tablet. Only the
//! authenticated media link owns the receiver. No serial or command crosses IPC.
use super::{Failure, Route, State, Status};
use remoteai_android_display::usb::{RefreshLease, RefreshTarget};
use std::time::Duration;
use tokio::{
    sync::{mpsc, oneshot},
    time::{sleep, timeout},
};

type Answer = oneshot::Sender<Result<(), Failure>>;
pub(super) type Control = mpsc::Sender<Answer>;

impl Status {
    pub(super) fn limited_usb(&self) -> bool {
        self.state == State::Connected
            && self.route == Some(Route::Usb)
            && self.mode.is_some_and(|m| m.fps == 144)
            && self.hz.is_some_and(|rate| (1.0..143.0).contains(&rate))
            && self.decoded.is_some()
    }
}

pub(super) async fn request(id: &str) -> Result<(), Failure> {
    let (tx, rx) = oneshot::channel();
    {
        let current = super::ACTIVE.lock().await;
        let active = current
            .as_ref()
            .filter(|h| h.id == id)
            .ok_or(Failure::Ended)?;
        active.grant.borrow().expiry()?;
        let status = active.status.borrow();
        if !status.limited_usb() {
            return Err(Failure::Refresh);
        }
        let control = status.refresh.as_ref().ok_or(Failure::Refresh)?;
        control.try_send(tx).map_err(|_| Failure::Refresh)?;
    }
    timeout(Duration::from_secs(6), rx)
        .await
        .map_err(|_| Failure::Refresh)?
        .map_err(|_| Failure::Ended)?
}

async fn apply(target: RefreshTarget) -> Result<(RefreshTarget, Option<RefreshLease>), Failure> {
    tokio::task::spawn_blocking(move || {
        let guard = target.enable().ok();
        (target, guard)
    })
    .await
    .map_err(|_| Failure::Refresh)
}

/// The first successful request owns the rate until media disconnect, even
/// if another page sends a duplicate request before the next feedback sample.
pub(super) async fn serve(mut target: RefreshTarget, mut requests: mpsc::Receiver<Answer>) {
    let mut guard = loop {
        let Some(reply) = requests.recv().await else {
            return;
        };
        if reply.is_closed() {
            continue;
        }
        let Ok((next, guard)) = apply(target).await else {
            return;
        };
        target = next;
        if let Some(guard) = guard {
            if reply.send(Ok(())).is_err() {
                return;
            }
            break guard;
        }
        // The caller may already have dismissed its request.
        let _ = reply.send(Err(Failure::Refresh));
    };
    requests.close();
    while let Some(reply) = requests.recv().await {
        let _ = reply.send(Err(Failure::Refresh));
    }
    loop {
        sleep(Duration::from_secs(2)).await;
        match tokio::task::spawn_blocking(move || guard.keep().ok().map(|()| guard)).await {
            Ok(Some(next)) => guard = next,
            _ => return,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::remote_desktop::extension::Mode;
    #[test]
    fn requires_live_decoded_feedback_below_a_selected_144_hz_usb_mode() {
        let mode = Mode {
            width: 3200,
            height: 2136,
            fps: 144,
        };
        let mut status = Status::connected(Route::Usb, mode);
        assert!(!status.limited_usb());
        status.hz = Some(60.0);
        assert!(!status.limited_usb());
        status.decoded = Some(144.0);
        assert!(status.limited_usb());
        for rate in [0.0, 143.98, 144.0, f32::NAN] {
            assert!(!Status {
                hz: Some(rate),
                ..status.clone()
            }
            .limited_usb());
        }
        assert!(!Status {
            state: State::Paused,
            ..status.clone()
        }
        .limited_usb());
        assert!(!Status {
            route: Some(Route::Lan),
            ..status.clone()
        }
        .limited_usb());
        assert!(!Status {
            mode: Some(Mode { fps: 120, ..mode }),
            ..status
        }
        .limited_usb());
    }
}

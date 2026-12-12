//! Windows Tokio timer waits can round a 3 ms group up to an entire 60 Hz frame. A sleeping
//! worker uses Rust's high-resolution Windows sleep without spinning or changing system timers.
use std::{
    sync::{
        mpsc::{self, SyncSender},
        OnceLock,
    },
    thread,
    time::Instant,
};
use tokio::sync::oneshot;

type Alarm = (Instant, oneshot::Sender<()>);

#[derive(Default)]
pub(super) struct Clock(OnceLock<Option<SyncSender<Alarm>>>);

impl Clock {
    pub async fn wait(&self, deadline: Instant) {
        if let Some(worker) = self.0.get_or_init(spawn) {
            let (wake, ready) = oneshot::channel();
            if worker.try_send((deadline, wake)).is_ok() && ready.await.is_ok() {
                return;
            }
        }
        tokio::time::sleep_until(deadline.into()).await;
    }
}

fn spawn() -> Option<SyncSender<Alarm>> {
    // One original video writer per peer, no queue of pending frames. Dropping the writer
    // disconnects the channel and ends the worker even when the last wait was cancelled.
    let (tx, rx) = mpsc::sync_channel::<Alarm>(1);
    thread::Builder::new()
        .name("desktop-rtp-clock".into())
        .spawn(move || {
            for (deadline, wake) in rx {
                thread::sleep(deadline.saturating_duration_since(Instant::now()));
                let _ = wake.send(());
            }
        })
        .ok()?;
    Some(tx)
}

//! The transfer owns progress. A direct transfer reports durable batches on a private
//! IPC channel and returns one terminal acknowledgement, including for a late subscriber.
use super::{authorize, boundary, Error, Job, Progress, Result, State, FAILED, INVALID};
use std::{sync::atomic::Ordering, time::Duration};
use tauri::{ipc::Channel, Webview};

impl Job {
    pub(super) fn progress(&self) -> Progress {
        let status = self.status.load(Ordering::Acquire);
        Progress {
            written: self.written.load(Ordering::Acquire),
            finished: status != 0,
            error: match status {
                INVALID => Some(super::super::INVALID),
                FAILED => Some(super::super::FAILED),
                _ => None,
            },
            elapsed_ms: if status == 0 {
                self.started.elapsed().as_millis()
            } else {
                u128::from(self.elapsed_ms.load(Ordering::Relaxed))
            },
        }
    }

    async fn watch(&self, mut publish: impl FnMut(Progress) -> Result<()>) -> Result<Progress> {
        let _guard = self.watching.try_lock().map_err(|_| Error::Unavailable)?;
        let mut previous = None;
        loop {
            let changed = self.changed.notified();
            let frame = self.progress();
            if frame.finished {
                return Ok(frame);
            }
            if previous != Some(frame.written) {
                previous = Some(frame.written);
                publish(frame)?;
            }
            changed.await;
        }
    }
}

#[tauri::command]
pub(crate) async fn codex_conversation_sync_native_watch(
    window: Webview,
    state: tauri::State<'_, State>,
    id: String,
    on_progress: Channel<Progress>,
) -> std::result::Result<Progress, String> {
    authorize(&window)?;
    let job = state
        .0
        .lock()
        .await
        .get(&id)
        .cloned()
        .ok_or_else(|| boundary(Error::Invalid))?;
    job.watch(|frame| on_progress.send(frame).map_err(|_| Error::Unavailable))
        .await
        .map_err(boundary)
}

#[tauri::command]
pub(crate) async fn codex_conversation_sync_native_confirm(
    window: Webview,
    state: tauri::State<'_, State>,
    id: String,
) -> std::result::Result<Progress, String> {
    authorize(&window)?;
    let job = state
        .0
        .lock()
        .await
        .get(&id)
        .cloned()
        .ok_or_else(|| boundary(Error::Invalid))?;
    // Called by the authorized peer only after its own job observed the final ACK.
    // Bound a lost acknowledgement independently of the remote command deadline.
    tokio::time::timeout(Duration::from_secs(15), job.watch(|_| Ok(())))
        .await
        .map_err(|_| boundary(Error::Unavailable))?
        .map_err(boundary)
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::FutureExt;

    #[tokio::test]
    async fn transfers_replay_the_prefix_and_publish_each_ack_without_a_timer() {
        let state = State::default();
        let (_, job) = state.register(128).await.unwrap();
        let mut received = vec![];
        let mut watching = Box::pin(job.watch(|progress| {
            received.push(progress.written);
            Ok(())
        }));
        assert!(watching.as_mut().now_or_never().is_none());
        assert!(job.watch(|_| Ok(())).await.is_err());
        job.advance(512);
        assert!(watching.as_mut().now_or_never().is_none());
        job.advance(1024);
        job.finish(Ok(()));
        let last = watching.await.unwrap();
        assert_eq!(received, vec![128, 512]);
        assert!(last.finished);
        assert_eq!(last.written, 1024);
        assert!(last.error.is_none());
        let late = job
            .watch(|_| panic!("no replay after completion"))
            .await
            .unwrap();
        assert!(late.finished);
        assert_eq!(late.written, 1024);
    }

    #[tokio::test]
    async fn a_failed_view_releases_the_subscription_and_finish_always_wakes_waiters() {
        let state = State::default();
        let (_, job) = state.register(0).await.unwrap();
        assert!(job.watch(|_| Err(Error::Unavailable)).await.is_err());
        let mut watching = Box::pin(job.watch(|_| Ok(())));
        assert!(watching.as_mut().now_or_never().is_none());
        job.finish(Err(Error::Invalid));
        assert_eq!(
            watching.await.unwrap().error,
            Some(super::super::super::INVALID)
        );
    }
}

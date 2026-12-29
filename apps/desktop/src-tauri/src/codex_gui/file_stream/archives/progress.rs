use super::{ArchiveProgress, Archives, GuiError, Job, Result};
use crate::codex_gui::GuiState;
use serde_json::{json, Value};
use std::{
    sync::{atomic::Ordering, Arc},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};

const COALESCE: Duration = Duration::from_millis(150);

struct Observation(Arc<Job>);

impl Drop for Observation {
    fn drop(&mut self) {
        // Preserve a full reconnect/claim grace period after detaching the last reader.
        if let Ok(mut state) = self.0.state.lock() {
            state.touched = Instant::now();
        }
        self.0.observers.fetch_sub(1, Ordering::Release);
    }
}

impl Archives {
    fn observe(&self, transfer: &str, id: &str) -> Result<Observation> {
        let jobs = self.0.lock().map_err(|_| GuiError::FileRead)?;
        let pending = jobs.get(id).ok_or(GuiError::FileExpired)?;
        if pending.transfer_id != transfer || !pending.job.update(None) {
            return Err(GuiError::FileExpired);
        }
        pending.job.observers.fetch_add(1, Ordering::AcqRel);
        Ok(Observation(pending.job.clone()))
    }
}

impl Observation {
    fn status(&self) -> Result<(ArchiveProgress, bool)> {
        let state = self.0.state.lock().map_err(|_| GuiError::FileRead)?;
        if self.0.cancelled.load(Ordering::Acquire) {
            return Err(GuiError::FileExpired);
        }
        Ok((state.progress.clone(), state.result.is_some()))
    }

    async fn stream(&self, id: &str, mut send: impl FnMut(&Value) -> bool) -> Result<()> {
        let mut previous = None;
        loop {
            let changed = self.0.changed.notified();
            let (progress, finished) = self.status()?;
            let frame = json!({"preparationId":id, "progress":progress, "finished":finished});
            if previous.as_ref() != Some(&frame) && !send(&frame) {
                return Err(GuiError::FileRead);
            }
            if finished {
                return Ok(());
            }
            previous = Some(frame);
            changed.await;
            // Coalesce work-unit events without periodic reads or unbounded queues.
            tokio::time::sleep(COALESCE).await;
        }
    }
}

/// Validate both existing capabilities. This operation never creates or claims a file.
pub(crate) async fn watch_archive(
    app: &AppHandle,
    transfer: &str,
    id: &str,
    send: impl FnMut(&Value) -> bool,
) -> bool {
    let state = app.state::<GuiState>();
    let Ok(observation) = state.downloads.0.archives.observe(transfer, id) else {
        return false;
    };
    observation.stream(id, send).await.is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::codex_gui::file_stream::{FileStreams, StreamOpen};

    #[tokio::test]
    async fn private_archive_observers_cannot_claim_the_file_or_cross_transfers() {
        let directory = tempfile::tempdir().unwrap();
        std::fs::create_dir(directory.path().join("archive")).unwrap();
        let streams = FileStreams::downloads();
        let opened = streams
            .prepare_archive(
                directory.path().canonicalize().unwrap(),
                StreamOpen {
                    thread_id: "owner".into(),
                    path: "archive".into(),
                    max_bytes: 1_000_000,
                },
            )
            .unwrap();
        let id = opened.data["preparationId"].as_str().unwrap();
        assert_eq!(opened.data["push"], true);
        assert!(streams.archives.observe("other", id).is_err());
        let view = streams.archives.observe("owner", id).unwrap();
        let mut messages = vec![];
        tokio::time::timeout(
            Duration::from_secs(5),
            view.stream(id, |frame| {
                messages.push(frame.clone());
                true
            }),
        )
        .await
        .unwrap()
        .unwrap();
        let last = messages.last().unwrap();
        assert_eq!(last["finished"], true);
        assert!(last.get("id").is_none());
        assert!(streams.poll_archive("other", id).is_err());
        let reply = streams.poll_archive("owner", id).unwrap();
        assert!(reply.data["id"].is_string());
        assert!(streams.poll_archive("owner", id).is_err());
        assert!(view.status().is_err());
    }
}

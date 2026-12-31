//! Reconcile stale WebView2 checkpoints on initial list, outside routine host snapshots.
use super::{model::Task, storage::Download};
use crate::provider_browser::downloads::restore_destination;
use uuid::Uuid;

pub(super) fn restore(app: &tauri::AppHandle, download: &mut Download) {
    restore_checkpoint(download, |id, task| {
        restore_destination(app, id, &task.name, task.size)
    });
}

fn restore_checkpoint(download: &mut Download, confirm: impl FnOnce(Uuid, &Task) -> Option<u64>) {
    if !download.from_disk {
        return;
    }
    let Some(record) = download.record.as_ref().filter(|record| !record.importing) else {
        return;
    };
    let Some(id) = interrupted_id(&record.task) else {
        return;
    };
    let Some(completed_at) = confirm(id, &record.task) else {
        return;
    };
    let mut task = record.task.clone();
    task.status = "completed".into();
    task.received = task.size;
    task.extra.remove("bytesPerSecond");
    task.extra.insert("message".into(), "".into());
    task.extra.insert("completedAt".into(), completed_at.into());
    if let Some(browser) = task.extra.get_mut("browser") {
        browser["canResume"] = false.into();
    }
    // A locked record must not prevent the rest of the manager from opening.
    if let Err(error) = download.put(task) {
        eprintln!("Could not restore browser download checkpoint: {error}");
    }
}

fn interrupted_id(task: &Task) -> Option<Uuid> {
    let browser = task.extra.get("browser")?;
    let source = task.extra.get("source")?;
    let id = browser["id"].as_str()?;
    if task.status != "downloading"
        || task.size == 0
        // The origin tab can disappear before the last progress event. Only the exact final
        // file in this transfer's own directory can prove completion, never the counter.
        || task.received > task.size
        || browser["awaitingConfirmation"] != false
        || task.id.strip_prefix("browser-") != Some(id)
        || source["owner"] != "desktop-local"
        || source["deviceId"] != "local"
        || task.extra.contains_key("sync")
    {
        return None;
    }
    let uuid = Uuid::parse_str(id).ok()?;
    (uuid.to_string() == id).then_some(uuid)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::download_files::DownloadFileState;
    use serde_json::json;

    fn checkpoint(id: Uuid) -> Task {
        serde_json::from_value(json!({
            "id": format!("browser-{id}"), "name": "report.xlsx", "status": "downloading",
            "size": 45828, "received": 45828, "bytesPerSecond": 0, "createdAt": 1000,
            "source": { "owner": "desktop-local", "deviceId": "local", "path": "report.xlsx" },
            "browser": { "id": id, "sequence": 1, "canResume": true, "awaitingConfirmation": false }
        }))
        .unwrap()
    }

    #[test]
    fn a_verified_final_file_recovers_partial_progress_and_stays_complete() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path();
        let id = Uuid::new_v4();
        let mut task = checkpoint(id);
        task.received = 24_288;
        task.extra.insert("bytesPerSecond".into(), 1024.into());
        let state = DownloadFileState::default();
        let entry = state.get(root, &task.id).unwrap();
        entry.lock().unwrap().put(task.clone()).unwrap();
        let skip = |item: &mut Download| restore_checkpoint(item, |_, _| panic!("not recoverable"));
        assert_eq!(
            state.list_with(root, skip).unwrap()[0].status,
            "downloading"
        );
        let restarted = DownloadFileState::default();
        let absent = restarted
            .list_with(root, |item| restore_checkpoint(item, |_, _| None))
            .unwrap();
        assert_eq!(absent[0].status, "downloading");
        assert_eq!(absent[0].received, 24_288);
        let restored = restarted
            .list_with(root, |item| {
                restore_checkpoint(item, |uuid, progress| {
                    assert_eq!(uuid, id);
                    assert_eq!(progress.name, "report.xlsx");
                    Some(1254)
                });
            })
            .unwrap();
        let saved = &restored[0];
        assert_eq!(saved.status, "completed");
        assert_eq!(saved.received, saved.size);
        assert_eq!(saved.extra["completedAt"], 1254);
        assert_eq!(saved.extra["browser"]["canResume"], false);
        assert_eq!(saved.extra["message"], "");
        assert!(!saved.extra.contains_key("bytesPerSecond"));
        let entry = restarted.get(root, &task.id).unwrap();
        let late = entry.lock().unwrap().put(task).unwrap();
        assert_eq!(late.status, "completed");
        let persisted = DownloadFileState::default().list_with(root, skip).unwrap();
        assert_eq!(persisted[0].status, "completed");
        assert_eq!(persisted[0].received, 45_828);
        assert_eq!(persisted[0].extra["completedAt"], 1254);
    }

    #[test]
    fn never_infer_success_for_a_failed_unconfirmed_or_mismatched_transfer() {
        let mut task = checkpoint(Uuid::new_v4());
        for status in ["failed", "paused", "queued", "completed"] {
            task.status = status.into();
            assert!(interrupted_id(&task).is_none());
        }
        task.status = "downloading".into();
        assert!(interrupted_id(&task).is_some());
        task.received += 1;
        assert!(interrupted_id(&task).is_none());
        task.received = 0;
        task.size = 0;
        assert!(interrupted_id(&task).is_none());
        let mut task = checkpoint(Uuid::new_v4());
        task.extra.get_mut("browser").unwrap()["awaitingConfirmation"] = true.into();
        assert!(interrupted_id(&task).is_none());
        let mut task = checkpoint(Uuid::new_v4());
        task.extra.get_mut("source").unwrap()["owner"] = "other".into();
        assert!(interrupted_id(&task).is_none());
        let mut task = checkpoint(Uuid::new_v4());
        task.id = format!("browser-{}", Uuid::new_v4());
        assert!(interrupted_id(&task).is_none());
    }
}

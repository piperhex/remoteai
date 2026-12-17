//! Resolve a completed download from its owner's record, never from a source path or URL.
use super::{
    disk,
    model::{DownloadError, Record, Result},
    root, DownloadFileState,
};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

pub(crate) fn preview_path(app: &AppHandle, id: &str, owner: &str) -> Option<PathBuf> {
    let entry = app
        .state::<DownloadFileState>()
        .get(&root(app).ok()?, id)
        .ok()?;
    let download = entry.lock().ok()?;
    let record = download.record.as_ref()?;
    let path = resolve(&download.directory, record, owner, |uuid, name| {
        crate::provider_browser::downloads::preview_path(app, uuid, name)
    })
    .ok()?;
    path.canonicalize().ok()
}

fn resolve(
    directory: &Path,
    record: &Record,
    owner: &str,
    browser_path: impl FnOnce(uuid::Uuid, &str) -> Option<PathBuf>,
) -> Result<PathBuf> {
    let task = &record.task;
    let source = task.extra.get("source").ok_or(DownloadError::Invalid)?;
    if owner.is_empty()
        || source["owner"].as_str() != Some(owner)
        || record.importing
        || !matches!(task.status.as_str(), "completed" | "ready")
        || task.extra.contains_key("sync")
    {
        return Err(DownloadError::Invalid);
    }
    let Some(browser) = task.extra.get("browser") else {
        return disk::ready_path(directory, record);
    };
    let id = browser["id"].as_str().ok_or(DownloadError::Invalid)?;
    if task.status != "completed"
        || task.id.strip_prefix("browser-") != Some(id)
        || browser["awaitingConfirmation"] != false
    {
        return Err(DownloadError::Invalid);
    }
    let uuid = uuid::Uuid::parse_str(id).map_err(|_| DownloadError::Invalid)?;
    let path = browser_path(uuid, &task.name).ok_or(DownloadError::Missing)?;
    disk::reject_link(path.parent().ok_or(DownloadError::Invalid)?)?;
    disk::reject_link(&path)?;
    if !path.is_file() || path.file_name() != Some(task.name.as_ref()) {
        return Err(DownloadError::Missing);
    }
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn fixture() -> Record {
        serde_json::from_value(json!({ "task": {
            "id": "task", "name": "report.pdf", "status": "completed", "received": 4, "size": 4,
            "source": { "owner": "owner", "path": "C:/untrusted/report.pdf" }
        }}))
        .unwrap()
    }

    #[test]
    fn managed_preview_uses_only_the_finished_owners_copy() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path();
        let mut record = disk::reset(path, fixture().task, false).unwrap();
        let read = |record: &Record, owner: &str| resolve(path, record, owner, |_, _| panic!());
        assert!(read(&record, "owner").is_err());
        disk::write(path, &mut record, 0, b"%PDF").unwrap();
        disk::finish(path, &mut record).unwrap();
        let file = path.join("files/report.pdf");
        assert_eq!(read(&record, "owner").unwrap(), file);
        assert!(read(&record, "another").is_err());
        assert!(read(&record, "").is_err());
        record.task.status = "saving".into();
        assert!(read(&record, "owner").is_err());
        record.task.status = "ready".into();
        record.task.extra.insert("sync".into(), json!({}));
        assert!(read(&record, "owner").is_err());
        record.task.extra.remove("sync");
        std::fs::remove_file(file).unwrap();
        assert!(read(&record, "owner").is_err());
    }

    #[test]
    fn webview_downloads_require_a_matching_confirmed_id_and_destination() {
        let directory = tempfile::tempdir().unwrap();
        let file = directory.path().join("report.pdf");
        std::fs::write(&file, b"%PDF").unwrap();
        let mut record = fixture();
        let id = uuid::Uuid::new_v4();
        record.task.id = format!("browser-{id}");
        record.task.extra.insert(
            "browser".into(),
            json!({ "id": id, "awaitingConfirmation": false }),
        );
        let read = |record: &Record| {
            resolve(directory.path(), record, "owner", |uuid, _| {
                assert_eq!(uuid, id);
                Some(file.clone())
            })
        };
        assert_eq!(read(&record).unwrap(), file);
        record.task.name = "other.pdf".into();
        assert!(read(&record).is_err());
        record.task.name = "report.pdf".into();
        record.task.extra.get_mut("browser").unwrap()["awaitingConfirmation"] = true.into();
        assert!(read(&record).is_err());
        record.task.extra.get_mut("browser").unwrap()["awaitingConfirmation"] = false.into();
        record.task.id = "browser-another".into();
        assert!(read(&record).is_err());
    }
}

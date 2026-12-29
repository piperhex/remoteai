//! Per-download serialization keeps filesystem work off the UI thread and unrelated jobs independent.
use super::{
    disk,
    manifest::ManifestBuilder,
    model::{DownloadError, Record, Result, Task},
    receiver::Receiver,
};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

#[derive(Default)]
pub(crate) struct DownloadFileState(
    Mutex<HashMap<PathBuf, Arc<Mutex<Download>>>>,
    pub(super) super::push::Hub,
);
pub(super) struct Download {
    pub lease: Option<super::sessions::Lease>,
    pub directory: PathBuf,
    pub record: Option<Record>,
    // Only checkpoints read from disk can be recovered without a live browser event.
    #[cfg(windows)]
    pub from_disk: bool,
    pub manifest: Option<ManifestBuilder>,
    pub receiver: Option<Receiver>,
    pub prepared: Option<Task>,
}
impl DownloadFileState {
    pub(super) fn get(&self, root: &Path, id: &str) -> Result<Arc<Mutex<Download>>> {
        self.entry(root, disk::directory(root, id)?, Some(id))
    }
    // Listing knows only the hashed directory. Resolve it under the same lock as a writer so
    // snapshots never open a live record.json while it is being replaced on Windows.
    fn entry(
        &self,
        root: &Path,
        directory: PathBuf,
        requested_id: Option<&str>,
    ) -> Result<Arc<Mutex<Download>>> {
        let mut entries = self.0.lock().map_err(|_| DownloadError::Storage)?;
        if let Some(entry) = entries.get(&directory) {
            return Ok(Arc::clone(entry));
        }
        if entries.len() >= 500 {
            return Err(DownloadError::Limit);
        }
        std::fs::create_dir_all(root)?;
        disk::reject_link(root)?;
        if directory.try_exists()? {
            disk::reject_link(&directory)?;
        }
        let record = if requested_id.is_none() || directory.join("record.json").try_exists()? {
            let record = disk::load(&directory)?;
            if requested_id.is_some_and(|id| id != record.task.id)
                || disk::directory(root, &record.task.id)? != directory
            {
                return Err(DownloadError::Invalid);
            }
            Some(record)
        } else {
            None
        };
        let entry = Arc::new(Mutex::new(Download {
            lease: None,
            directory: directory.clone(),
            #[cfg(windows)]
            from_disk: record.is_some(),
            record,
            manifest: None,
            receiver: None,
            prepared: None,
        }));
        entries.insert(directory, Arc::clone(&entry));
        Ok(entry)
    }
    pub(super) fn list(&self, root: &Path) -> Result<Vec<Task>> {
        self.list_with(root, |_| {})
    }
    pub(super) fn list_with(
        &self,
        root: &Path,
        inspect: impl Fn(&mut Download),
    ) -> Result<Vec<Task>> {
        std::fs::create_dir_all(root)?;
        let mut tasks = Vec::new();
        for entry in std::fs::read_dir(root)? {
            let entry = entry?;
            if !entry.file_type()?.is_dir() {
                continue;
            }
            let download = self.entry(root, entry.path(), None)?;
            let mut download = download.lock().map_err(|_| DownloadError::Storage)?;
            inspect(&mut download);
            let Some(record) = &download.record else {
                continue;
            };
            let mut task = record.task.clone();
            if record.importing {
                task.extra.insert("nativeImportPending".into(), true.into());
            }
            if task.ready() && !task.external() && disk::ready_path(&entry.path(), record).is_err()
            {
                task.status = "failed".into();
                task.extra.insert(
                    "message".into(),
                    "client.errorsCodexGui.fileNotFoundMakeSureItStillExists".into(),
                );
            }
            tasks.push(task);
        }
        Ok(tasks)
    }
    pub(super) fn remove(&self, root: &Path, id: &str) -> Result<()> {
        let entry = self.get(root, id)?;
        let mut download = entry.lock().map_err(|_| DownloadError::Storage)?;
        if download
            .lease
            .as_ref()
            .is_some_and(super::sessions::Lease::active)
        {
            return Err(DownloadError::Replay);
        }
        download.receiver = None;
        if download.directory.exists() {
            std::fs::remove_dir_all(&download.directory)?;
        }
        download.record = None;
        self.0
            .lock()
            .map_err(|_| DownloadError::Storage)?
            .remove(&download.directory);
        Ok(())
    }
}
impl Download {
    pub(super) fn record(&mut self) -> Result<&mut Record> {
        self.record.as_mut().ok_or(DownloadError::Missing)
    }
    pub(super) fn put(&mut self, task: Task) -> Result<Task> {
        task.validate()?;
        // Independent desktop and LAN observers can deliver browser progress out of order.
        let sequence = |task: &Task| task.extra.get("browser")?.get("sequence")?.as_u64();
        if let Some(record) = &self.record {
            if (record.task.extra.contains_key("browser")
                && record.task.status == "completed"
                && task.status != "completed")
                || sequence(&task)
                    .zip(sequence(&record.task))
                    .is_some_and(|(next, previous)| next < previous)
            {
                return Ok(record.task.clone());
            }
        }
        let mut record = self.record.clone().unwrap_or(Record {
            task: task.clone(),
            ranges: vec![],
            complete: false,
            importing: false,
        });
        if record.complete && (task.name != record.task.name || task.size != record.task.size) {
            return Err(DownloadError::Invalid);
        }
        record.task = task;
        if record.task.ready() && !record.task.external() {
            disk::finish(&self.directory, &mut record)?;
        }
        disk::persist(&self.directory, &record)?;
        #[cfg(windows)]
        {
            self.from_disk = false;
        }
        self.record = Some(record.clone());
        Ok(record.task)
    }
    pub(super) fn reset(&mut self, task: Task, importing: bool) -> Result<Task> {
        task.validate()?;
        self.receiver = None;
        self.record = Some(disk::reset(&self.directory, task.clone(), importing)?);
        #[cfg(windows)]
        {
            self.from_disk = false;
        }
        Ok(task)
    }
    pub(super) fn write(&mut self, offset: u64, bytes: &[u8]) -> Result<Task> {
        let directory = self.directory.clone();
        let record = self.record()?;
        disk::write(&directory, record, offset, bytes)?;
        Ok(record.task.clone())
    }
}

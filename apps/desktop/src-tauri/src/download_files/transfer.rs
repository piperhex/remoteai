use super::{
    disk,
    manifest::{ManifestBuilder, HASHES_PER_PAGE},
    model::{DownloadError, Result, Task},
    receiver::Receiver,
    storage::{Download, DownloadFileState},
    DownloadFileAction as Action, Reply,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::path::Path;

pub(super) fn perform(
    state: &DownloadFileState,
    root: &Path,
    action: Action,
    client: Option<&str>,
) -> Result<Reply> {
    let id = match &action {
        Action::Put { task }
        | Action::Reset { task }
        | Action::ImportBegin { task }
        | Action::ImportEnd { task }
        | Action::BeginLegacy { task }
        | Action::BeginBulk { task, .. } => &task.id,
        Action::Legacy { id, .. }
        | Action::Page { id, .. }
        | Action::StartBulk { id, .. }
        | Action::Next { id }
        | Action::Stop { id } => id,
        _ => return Err(DownloadError::Invalid),
    };
    let entry = state.get(root, id)?;
    let mut download = entry.lock().map_err(|_| DownloadError::Storage)?;
    super::sessions::check_writer(&mut download, client)?;
    match action {
        Action::Put { task } => download.put(task).map(Reply::Task),
        Action::Reset { task } => download.reset(task, false).map(Reply::Task),
        Action::ImportBegin { task } => download.reset(task, true).map(Reply::Task),
        Action::ImportEnd { task } => {
            let task = download.put(task)?;
            download.record()?.importing = false;
            disk::persist(
                &download.directory,
                download.record.as_ref().ok_or(DownloadError::Missing)?,
            )?;
            Ok(Reply::Task(task))
        }
        Action::BeginLegacy { task } => begin_legacy(&mut download, task).map(Reply::Task),
        Action::Legacy { offset, data, .. } => legacy(&mut download, offset, data).map(Reply::Task),
        Action::BeginBulk { task, manifest } => {
            let builder = ManifestBuilder::new(manifest)?;
            if builder.manifest.size != task.size {
                return Err(DownloadError::Manifest);
            }
            let pages = builder.manifest.block_count.div_ceil(HASHES_PER_PAGE);
            task.validate()?;
            download.prepared = Some(task);
            download.manifest = Some(builder);
            Ok(Reply::Pages { pages })
        }
        Action::Page { page, .. } => {
            download
                .manifest
                .as_mut()
                .ok_or(DownloadError::Manifest)?
                .page(page)?;
            Ok(Reply::Empty)
        }
        Action::StartBulk { material, .. } => start_bulk(&mut download, material).map(Reply::Task),
        Action::Next { .. } => download
            .receiver
            .as_mut()
            .ok_or(DownloadError::Invalid)?
            .next()
            .map(Reply::Request),
        Action::Stop { .. } => {
            download.receiver = None;
            download.manifest = None;
            Ok(Reply::Empty)
        }
        _ => Err(DownloadError::Invalid),
    }
}
fn begin_legacy(download: &mut Download, mut task: Task) -> Result<Task> {
    task.validate()?;
    let resume = download.record.as_ref().filter(|r| {
        !r.complete
            && r.task.manifest.is_none()
            && task.revision.is_some()
            && task.revision == r.task.revision
            && task.size == r.task.size
    });
    task.status = "downloading".into();
    task.manifest = None;
    task.extra.insert("protocol".into(), "legacy".into());
    task.extra.insert("verified".into(), false.into());
    task.extra.remove("checkpoint");
    task.received = resume
        .and_then(|r| {
            r.ranges
                .first()
                .filter(|range| range.0 == 0)
                .map(|range| range.1)
        })
        .unwrap_or(0);
    if resume.is_some() {
        download.put(task)
    } else {
        task.received = 0;
        download.reset(task, false)
    }
}
fn legacy(download: &mut Download, offset: u64, data: String) -> Result<Task> {
    if data.len() > 4 * 1024 * 1024 {
        return Err(DownloadError::Limit);
    }
    let record = download.record()?;
    if offset != record.task.received
        || offset >= record.task.size
        || record.task.manifest.is_some()
    {
        return Err(DownloadError::Invalid);
    }
    let bytes = STANDARD.decode(data).map_err(|_| DownloadError::Invalid)?;
    let expected = (record.task.size - offset).min(256 * 1024) as usize;
    if bytes.len() != expected {
        return Err(DownloadError::Integrity);
    }
    download.write(offset, &bytes)
}
fn start_bulk(download: &mut Download, material: super::receiver::ReceiverKey) -> Result<Task> {
    if material.transfer_id != download.record()?.task.id {
        return Err(DownloadError::Invalid);
    }
    let builder = download.manifest.take().ok_or(DownloadError::Manifest)?;
    let mut receiver = Receiver::new(builder, material)?;
    let previous = download.record()?.task.clone();
    let changed = previous
        .manifest
        .as_ref()
        .is_some_and(|m| m.manifest_id != receiver.manifest.manifest.manifest_id)
        || previous.size != receiver.manifest.manifest.size;
    let mut task = download.prepared.take().ok_or(DownloadError::Invalid)?;
    task.manifest = Some(receiver.manifest.manifest.clone());
    task.size = receiver.manifest.manifest.size;
    task.status = "downloading".into();
    task.extra.insert("protocol".into(), "bulk".into());
    task.extra.remove("checkpoint");
    task.extra.insert("verified".into(), false.into());
    if changed || !download.directory.join("payload.part").exists() {
        task.received = 0;
        download.reset(task, false)?;
    } else {
        download.put(task)?;
    }
    let directory = download.directory.clone();
    receiver.restore(&directory, download.record()?)?;
    download.receiver = Some(receiver);
    Ok(download.record()?.task.clone())
}

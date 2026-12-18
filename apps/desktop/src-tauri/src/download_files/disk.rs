//! Durable payloads and checkpoints. A ready file is the renamed payload, never a second copy.
use super::model::{DownloadError, Record, Result, Task, MAX_FILE_BYTES, MAX_WRITE_BYTES};
use base64::{engine::general_purpose::STANDARD, Engine};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{BufReader, BufWriter, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
};

pub(super) fn directory(root: &Path, id: &str) -> Result<PathBuf> {
    if id.is_empty() || id.len() > 256 {
        return Err(DownloadError::Invalid);
    }
    Ok(root.join(hex::encode(Sha256::digest(id.as_bytes()))))
}
pub(super) fn reject_link(path: &Path) -> Result<()> {
    if fs::symlink_metadata(path)?.file_type().is_symlink() {
        return Err(DownloadError::Invalid);
    }
    Ok(())
}
pub(super) fn load(directory: &Path) -> Result<Record> {
    let path = directory.join("record.json");
    reject_link(&path)?;
    let file = File::open(path)?;
    if file.metadata()?.len() > 8 * 1024 * 1024 {
        return Err(DownloadError::Limit);
    }
    let record: Record =
        serde_json::from_reader(BufReader::new(file)).map_err(|_| DownloadError::Storage)?;
    record.task.validate()?;
    Ok(record)
}
pub(super) fn persist(directory: &Path, record: &Record) -> Result<()> {
    fs::create_dir_all(directory)?;
    let mut temporary = tempfile::NamedTempFile::new_in(directory)?;
    {
        let mut writer = BufWriter::new(&mut temporary);
        serde_json::to_writer(&mut writer, record).map_err(|_| DownloadError::Storage)?;
        writer.flush()?;
    }
    temporary.as_file().sync_all()?;
    let target = directory.join("record.json");
    // Windows can deny replacement while another process briefly has the old checkpoint open.
    // Reuse the synced file and bound the wait on the download worker, even for a permanent denial.
    #[cfg(windows)]
    for delay in [5, 10, 20, 40, 80, 160] {
        use windows_sys::Win32::Foundation::{
            ERROR_ACCESS_DENIED, ERROR_LOCK_VIOLATION, ERROR_SHARING_VIOLATION,
        };
        match temporary.persist(&target) {
            Ok(_) => return Ok(()),
            Err(error) => {
                if !matches!(
                    error.error.raw_os_error().map(|code| code as u32),
                    Some(ERROR_ACCESS_DENIED | ERROR_LOCK_VIOLATION | ERROR_SHARING_VIOLATION)
                ) {
                    return Err(DownloadError::Storage);
                }
                temporary = error.file;
                std::thread::sleep(std::time::Duration::from_millis(delay));
            }
        }
    }
    temporary
        .persist(target)
        .map_err(|_| DownloadError::Storage)?;
    Ok(())
}
pub(super) fn reset(directory: &Path, task: Task, importing: bool) -> Result<Record> {
    fs::create_dir_all(directory)?;
    let path = directory.join("payload.part");
    if path.exists() {
        reject_link(&path)?;
    }
    File::create(path)?.sync_all()?;
    let record = Record {
        task,
        ranges: vec![],
        complete: false,
        importing,
    };
    persist(directory, &record)?;
    Ok(record)
}

pub(super) fn write(
    directory: &Path,
    record: &mut Record,
    offset: u64,
    bytes: &[u8],
) -> Result<()> {
    let end = offset
        .checked_add(bytes.len() as u64)
        .ok_or(DownloadError::Invalid)?;
    let limit = if record.task.size == 0 {
        MAX_FILE_BYTES
    } else {
        record.task.size
    };
    if record.complete || bytes.is_empty() || bytes.len() > MAX_WRITE_BYTES || end > limit {
        return Err(DownloadError::Invalid);
    }
    let path = directory.join("payload.part");
    reject_link(&path)?;
    let mut file = File::options().write(true).open(path)?;
    file.seek(SeekFrom::Start(offset))?;
    file.write_all(bytes)?;
    // The durable checkpoint must never claim bytes that have not reached the filesystem.
    file.sync_data()?;
    let mut next = record.clone();
    next.ranges.push((offset, end));
    next.ranges.sort_unstable();
    let mut ranges: Vec<(u64, u64)> = Vec::new();
    for (start, end) in next.ranges {
        if let Some(last) = ranges.last_mut().filter(|last| last.1 >= start) {
            last.1 = last.1.max(end);
        } else {
            ranges.push((start, end));
        }
    }
    next.ranges = ranges;
    next.task.received = next.ranges.iter().map(|(start, end)| end - start).sum();
    persist(directory, &next)?;
    *record = next;
    Ok(())
}

pub(super) fn read_range(directory: &Path, offset: u64, length: usize) -> Result<Vec<u8>> {
    let path = directory.join("payload.part");
    reject_link(&path)?;
    let mut file = File::open(path)?;
    file.seek(SeekFrom::Start(offset))?;
    let mut bytes = vec![0; length];
    file.read_exact(&mut bytes)?;
    Ok(bytes)
}
pub(super) fn ready_path(directory: &Path, record: &Record) -> Result<PathBuf> {
    if !record.complete {
        return Err(DownloadError::Missing);
    }
    let parent = directory.join("files");
    let path = parent.join(&record.task.name);
    reject_link(&parent)?;
    reject_link(&path)?;
    let metadata = fs::metadata(&path)?;
    if !metadata.is_file() || metadata.len() != record.task.size {
        return Err(DownloadError::Missing);
    }
    Ok(path)
}
/// Read only a published mind map from the requesting account. The host supplies no file path.
pub(super) fn read_map_export(
    directory: &Path,
    record: &Record,
    owner: &str,
    offset: u64,
) -> Result<String> {
    const CHUNK: u64 = 1024 * 1024;
    let task = &record.task;
    let source = task.extra.get("source").ok_or(DownloadError::Invalid)?;
    let limit = if task.name.ends_with(".rmind") {
        128 * CHUNK
    } else if task.name.ends_with(".xmind") {
        16 * CHUNK
    } else {
        return Err(DownloadError::Invalid);
    };
    if !task.ready()
        || task.external()
        || task.size > limit
        || offset >= task.size
        || owner.is_empty()
        || source["owner"].as_str() != Some(owner)
        || source["deviceId"] != "mind-map"
    {
        return Err(DownloadError::Invalid);
    }
    let mut file = File::open(ready_path(directory, record)?)?;
    file.seek(SeekFrom::Start(offset))?;
    let mut bytes = vec![0; (task.size - offset).min(CHUNK) as usize];
    file.read_exact(&mut bytes)?;
    Ok(STANDARD.encode(bytes))
}

pub(super) fn finish(directory: &Path, record: &mut Record) -> Result<()> {
    if record.complete {
        ready_path(directory, record)?;
        return Ok(());
    }
    let size = record.task.size;
    let mut covered = 0;
    for &(start, end) in &record.ranges {
        if start != covered || end < start {
            return Err(DownloadError::Integrity);
        }
        covered = end;
    }
    if covered != size {
        return Err(DownloadError::Integrity);
    }
    let parent = directory.join("files");
    fs::create_dir_all(&parent)?;
    reject_link(&parent)?;
    let final_path = parent.join(&record.task.name);
    let partial = directory.join("payload.part");
    // A crash after rename but before metadata publication is recoverable without another copy.
    let path = if partial.exists() {
        &partial
    } else {
        &final_path
    };
    reject_link(path)?;
    let mut file = File::options().read(true).write(true).open(path)?;
    if file.metadata()?.len() != size {
        return Err(DownloadError::Integrity);
    }
    if let Some(manifest) = &record.task.manifest {
        let mut hash = Sha256::new();
        let mut bytes = vec![0; MAX_WRITE_BYTES];
        loop {
            let count = file.read(&mut bytes)?;
            if count == 0 {
                break;
            }
            hash.update(&bytes[..count]);
        }
        if hex::encode(hash.finalize()) != manifest.file_hash {
            return Err(DownloadError::Integrity);
        }
    }
    file.sync_all()?;
    drop(file);
    if partial.exists() {
        fs::rename(&partial, &final_path)?;
    }
    record.complete = true;
    record.task.received = size;
    record.task.extra.insert("verified".into(), true.into());
    persist(directory, record)
}

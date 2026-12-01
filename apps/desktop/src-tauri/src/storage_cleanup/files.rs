//! Only allowlisted paths below the application's own data root are traversed.
use super::models::{Candidate, Category, Error, Outcome};
use std::{
    fs,
    path::Path,
    time::{Duration, SystemTime},
};

pub(super) const RETENTION: Duration = Duration::from_secs(7 * 24 * 60 * 60);
const MAX_ENTRIES: usize = 100_000;

fn linked(metadata: &fs::Metadata) -> bool {
    if metadata.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const REPARSE_POINT: u32 = 0x400;
        if metadata.file_attributes() & REPARSE_POINT != 0 {
            return true;
        }
    }
    false
}

/// Check every ancestor again before deletion; junctions must never expand the scope.
pub(super) fn metadata(root: &Path, path: &Path) -> Result<fs::Metadata, Error> {
    let relative = path.strip_prefix(root).map_err(|_| Error::Unavailable)?;
    if !root.is_absolute() {
        return Err(Error::Unavailable);
    }
    let mut cursor = root.to_path_buf();
    let mut value = fs::symlink_metadata(&cursor).map_err(|_| Error::Unavailable)?;
    if linked(&value) {
        return Err(Error::Unavailable);
    }
    for component in relative.components() {
        if !matches!(component, std::path::Component::Normal(_)) {
            return Err(Error::Unavailable);
        }
        cursor.push(component);
        value = fs::symlink_metadata(&cursor).map_err(|_| Error::Unavailable)?;
        if linked(&value) {
            return Err(Error::Unavailable);
        }
    }
    Ok(value)
}

pub(super) fn old(metadata: &fs::Metadata, now: SystemTime) -> bool {
    metadata
        .modified()
        .ok()
        .and_then(|time| now.duration_since(time).ok())
        .is_some_and(|age| age >= RETENTION)
}

pub(super) fn candidate(root: &Path, path: &Path, category: Category) -> Result<Candidate, Error> {
    let meta = metadata(root, path)?;
    if !meta.is_file() && !meta.is_dir() {
        return Err(Error::Unavailable);
    }
    Ok(Candidate {
        category,
        path: path.into(),
        bytes: if meta.is_file() { meta.len() } else { 0 },
        modified: meta.modified().map_err(|_| Error::Unavailable)?,
        directory: meta.is_dir(),
    })
}

/// A version is eligible only if its entire tree is old, readable and contains no links.
pub(super) fn version_tree(
    root: &Path,
    path: &Path,
    now: SystemTime,
) -> Result<Vec<Candidate>, Error> {
    let mut pending = vec![path.to_path_buf()];
    let mut found = Vec::new();
    while let Some(path) = pending.pop() {
        let meta = metadata(root, &path)?;
        if !old(&meta, now) || found.len() >= MAX_ENTRIES {
            return Err(Error::Unavailable);
        }
        let item = candidate(root, &path, Category::OldCli)?;
        if item.directory {
            for entry in fs::read_dir(&path).map_err(|_| Error::Unavailable)? {
                pending.push(entry.map_err(|_| Error::Unavailable)?.path());
            }
        }
        found.push(item);
    }
    Ok(found)
}

pub(super) fn unchanged(root: &Path, item: &Candidate) -> bool {
    metadata(root, &item.path).is_ok_and(|meta| {
        !item.directory
            && meta.is_file()
            && meta.len() == item.bytes
            && meta.modified().ok() == Some(item.modified)
    })
}

pub(super) fn remove(root: &Path, item: &Candidate, outcome: &mut Outcome) {
    if !unchanged(root, item) {
        outcome.skipped_files += 1;
        return;
    }
    match fs::remove_file(&item.path) {
        Ok(()) => {
            outcome.freed_bytes += item.bytes;
            outcome.removed_files += 1;
        }
        Err(_) => outcome.failed_files += 1,
    }
}

pub(super) fn remove_empty(root: &Path, item: &Candidate) {
    if item.directory && metadata(root, &item.path).is_ok_and(|meta| meta.is_dir()) {
        // A new or locked file keeps its parent intact. Never recursively delete a directory.
        if let Err(error) = fs::remove_dir(&item.path) {
            if !matches!(
                error.kind(),
                std::io::ErrorKind::DirectoryNotEmpty | std::io::ErrorKind::NotFound
            ) {
                eprintln!(
                    "storage cleanup: empty directory retained ({:?})",
                    error.kind()
                );
            }
        }
    }
}

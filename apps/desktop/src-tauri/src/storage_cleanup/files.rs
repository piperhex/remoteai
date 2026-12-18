//! Only allowlisted paths below the application's own data root are traversed.
use super::models::{Candidate, Category, Error, Outcome, VersionPolicy};
use crate::codex_gui::releases::entrypoint;
use std::{
    collections::HashSet,
    fs,
    path::Path,
    time::{Duration, SystemTime},
};

pub(super) const RETENTION: Duration = Duration::from_secs(7 * 24 * 60 * 60);
const MAX_ENTRIES: usize = 100_000;

#[cfg(windows)]
fn linked(metadata: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const REPARSE_POINT: u32 = 0x400;
    metadata.file_type().is_symlink() || metadata.file_attributes() & REPARSE_POINT != 0
}

#[cfg(not(windows))]
fn linked(metadata: &fs::Metadata) -> bool {
    metadata.file_type().is_symlink()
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

/// Both policies require a readable, link-free tree. Manual scans also promise a seven-day grace period.
pub(super) fn version_tree(
    root: &Path,
    path: &Path,
    policy: VersionPolicy,
) -> Result<Vec<Candidate>, Error> {
    let mut pending = vec![path.to_path_buf()];
    let mut found = Vec::new();
    while let Some(path) = pending.pop() {
        let meta = metadata(root, &path)?;
        if found.len() >= MAX_ENTRIES
            || matches!(policy, VersionPolicy::Manual(now) if !old(&meta, now))
        {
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

pub(super) fn remove_group(
    root: &Path,
    group: &[Candidate],
    allowed: &HashSet<&Path>,
    outcome: &mut Outcome,
) {
    let binary = group[0].path.join(entrypoint());
    let mut executable = None;
    let mut complete = true;
    for item in group.iter().filter(|item| !item.directory) {
        if !allowed.contains(item.path.as_path()) {
            outcome.skipped_files += 1;
            complete = false;
        } else if item.path == binary {
            executable = Some(item);
        } else {
            complete &= remove(root, item, outcome);
        }
    }
    // An interrupted or partial cleanup must leave the package recognizable on the next scan.
    if let Some(item) = executable {
        if complete {
            remove(root, item, outcome);
        } else {
            outcome.skipped_files += 1;
        }
    }
}

fn remove(root: &Path, item: &Candidate, outcome: &mut Outcome) -> bool {
    if !unchanged(root, item) {
        outcome.skipped_files += 1;
        return false;
    }
    match fs::remove_file(&item.path) {
        Ok(()) => {
            outcome.freed_bytes += item.bytes;
            outcome.removed_files += 1;
            true
        }
        Err(_) => {
            outcome.failed_files += 1;
            false
        }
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

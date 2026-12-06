//! A bounded file list for project folders without a Git index.
use super::{MAX_FILES, SCAN_TIME};
use std::{fs, path::Path, time::Instant};

pub(super) fn list(root: &Path) -> Option<Vec<String>> {
    let mut pending = vec![root.to_owned()];
    let mut paths = Vec::new();
    let mut entries = 0;
    let started = Instant::now();
    while let Some(directory) = pending.pop() {
        // A link or junction can replace a directory between successive reads.
        if directory.canonicalize().ok()? != directory {
            continue;
        }
        for entry in fs::read_dir(&directory).ok()? {
            entries += 1;
            if entries > MAX_FILES || started.elapsed() > SCAN_TIME {
                return None;
            }
            let entry = entry.ok()?;
            let kind = entry.file_type().ok()?;
            let path = entry.path();
            if kind.is_dir() {
                if !matches!(
                    entry.file_name().to_str(),
                    Some(".git" | ".svn" | "node_modules" | ".codex-tmp")
                ) {
                    pending.push(path);
                }
            } else if kind.is_file() || kind.is_symlink() {
                paths.push(
                    path.strip_prefix(root)
                        .ok()?
                        .to_str()?
                        .replace(std::path::MAIN_SEPARATOR, "/"),
                );
            }
        }
    }
    Some(paths)
}

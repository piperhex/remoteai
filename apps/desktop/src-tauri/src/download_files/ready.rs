//! Reuse completed local copies without repeating download-time content verification.
use std::{path::PathBuf, time::SystemTime};
use tempfile::TempDir;

pub(super) struct ReadyDownload {
    // External applications may keep using this path until Remote AI exits.
    pub(super) directory: TempDir,
    pub(super) path: PathBuf,
    pub(super) size: u64,
    pub(super) modified: SystemTime,
}

impl ReadyDownload {
    pub(super) fn is_valid(&self) -> bool {
        self.matches_snapshot().unwrap_or(false)
    }

    fn matches_snapshot(&self) -> std::io::Result<bool> {
        let metadata = std::fs::symlink_metadata(&self.path)?;
        if !metadata.is_file()
            || metadata.len() != self.size
            || !std::fs::symlink_metadata(self.directory.path())?.is_dir()
        {
            return Ok(false);
        }
        // Metadata detects removed or edited copies without reading and hashing the whole file again.
        if std::fs::canonicalize(&self.path)?.parent()
            != Some(std::fs::canonicalize(self.directory.path())?.as_path())
        {
            return Ok(false);
        }
        Ok(metadata.modified()? == self.modified)
    }
}

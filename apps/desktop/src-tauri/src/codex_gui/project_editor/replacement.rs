//! Common commit point for text, paged edits, chunked uploads and workbooks.
use super::{resolve, stream, GuiError, Result, Target};
use std::{
    fs::{self, File, Metadata},
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
};
use tempfile::NamedTempFile;

#[cfg(target_os = "macos")]
#[path = "macos_metadata.rs"]
mod macos;

/// Check whether cancellation and rollback can remove the file before writing any draft bytes.
pub(super) fn stage(path: &Path) -> Result<NamedTempFile> {
    let parent = path.parent().ok_or(GuiError::ProjectFileWrite)?;
    #[cfg(target_os = "macos")]
    super::macos_staging::check_parent(parent, false).map_err(|_| GuiError::ProjectFileWrite)?;
    let staged = NamedTempFile::new_in(parent).map_err(|_| GuiError::ProjectFileWrite)?;
    #[cfg(target_os = "macos")]
    super::macos_staging::check_inheritance(path, staged.as_file())
        .map_err(|_| GuiError::ProjectFileWrite)?;
    Ok(staged)
}

pub(super) struct Original<'a> {
    target: &'a Target,
    path: &'a Path,
    revision: &'a str,
}

impl<'a> Original<'a> {
    pub(super) fn new(target: &'a Target, path: &'a Path, revision: &'a str) -> Self {
        Self {
            target,
            path,
            revision,
        }
    }

    pub(super) fn replace(self, staged: NamedTempFile) -> Result<()> {
        self.replace_cancellable(staged, None)
    }

    /// Prepare the new inode completely before the last version and cancellation checks.
    /// Until persist succeeds only the temporary file has been changed.
    pub(super) fn replace_cancellable(
        self,
        staged: NamedTempFile,
        cancelled: Option<&AtomicBool>,
    ) -> Result<()> {
        let before = self.metadata()?;
        if before.permissions().readonly() {
            return Err(GuiError::ProjectFileWrite);
        }
        let mut source = open(self.path, &before)?;
        if stream::scan(&mut source, None, 0, cancelled)?.revision != self.revision {
            return Err(GuiError::ProjectFileConflict);
        }
        // Hash while the staged contents still have private permissions. Metadata is read from
        // the same open file and a concurrent edit invalidates the version before commit.
        verify_staging(&staged)?;
        prepare(&source, &before, staged.as_file())?;
        staged
            .as_file()
            .sync_all()
            .map_err(|_| GuiError::ProjectFileWrite)?;
        verify_staging(&staged)?;
        if !same_version(&before, &self.metadata()?) {
            return Err(GuiError::ProjectFileConflict);
        }
        if cancelled.is_some_and(|flag| flag.load(Ordering::Relaxed)) {
            return Err(GuiError::FileExpired);
        }
        // On Windows our read handle can prevent replacement. Keep it through the final version check.
        #[cfg(windows)]
        drop(source);
        staged
            .persist(self.path)
            .map_err(|_| GuiError::ProjectFileWrite)?;
        Ok(())
    }

    fn metadata(&self) -> Result<Metadata> {
        if resolve(self.target)? != self.path {
            return Err(GuiError::ProjectFileConflict);
        }
        fs::symlink_metadata(self.path)
            .ok()
            .filter(Metadata::is_file)
            .ok_or(GuiError::ProjectFileConflict)
    }
}

fn verify_staging(staged: &NamedTempFile) -> Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let file = staged
            .as_file()
            .metadata()
            .map_err(|_| GuiError::ProjectFileWrite)?;
        let path = fs::symlink_metadata(staged.path()).map_err(|_| GuiError::ProjectFileWrite)?;
        if file.nlink() != 1 || file.dev() != path.dev() || file.ino() != path.ino() {
            return Err(GuiError::ProjectFileWrite);
        }
    }
    #[cfg(not(unix))]
    if !fs::symlink_metadata(staged.path()).is_ok_and(|metadata| metadata.is_file()) {
        return Err(GuiError::ProjectFileWrite);
    }
    Ok(())
}

#[cfg(target_os = "macos")]
use macos::{open, prepare, same_version};

#[cfg(not(target_os = "macos"))]
fn open(path: &Path, _: &Metadata) -> Result<File> {
    File::open(path).map_err(|_| GuiError::FileRead)
}

#[cfg(not(target_os = "macos"))]
fn prepare(_: &File, before: &Metadata, staged: &File) -> Result<()> {
    staged
        .set_permissions(before.permissions())
        .map_err(|_| GuiError::ProjectFileWrite)
}

#[cfg(not(target_os = "macos"))]
fn same_version(before: &Metadata, after: &Metadata) -> bool {
    before.len() == after.len()
        && before.permissions() == after.permissions()
        && before.modified().ok() == after.modified().ok()
        && before.created().ok() == after.created().ok()
}

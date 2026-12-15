use super::{Error, Result};
use std::{
    fs,
    path::{Path, PathBuf},
};

pub(super) const MAX_ENTRIES: usize = 100_000;

#[cfg(target_os = "macos")]
pub(super) const LOCK_FLAGS: u32 = {
    // Darwin sys/stat.h. libc does not expose SF_NOUNLINK on macOS.
    const SF_NOUNLINK: u32 = 0x0010_0000;
    libc::UF_IMMUTABLE | libc::SF_IMMUTABLE | libc::UF_APPEND | libc::SF_APPEND | SF_NOUNLINK
};

pub(super) struct Entry {
    pub path: PathBuf,
    pub directory: bool,
    pub size: u64,
}

/// Plan the complete tree first; never follow links or partly copy an unsupported tree.
pub(super) fn scan(source: &Path) -> Result<Vec<Entry>> {
    scan_checked(source, &mut || Ok(()))
}

pub(super) fn scan_checked(
    source: &Path,
    check: &mut dyn FnMut() -> Result<()>,
) -> Result<Vec<Entry>> {
    let mut entries = Vec::new();
    let mut pending = vec![source.to_owned()];
    while let Some(path) = pending.pop() {
        check()?;
        if entries.len() + pending.len() >= MAX_ENTRIES {
            return Err(Error::TooMany);
        }
        let metadata = fs::symlink_metadata(&path).map_err(|_| Error::Operation)?;
        if super::paths::is_link(&metadata) || (!metadata.is_dir() && !metadata.is_file()) {
            return Err(Error::Link);
        }
        if metadata.is_dir() {
            let mut children = Vec::new();
            for child in fs::read_dir(&path).map_err(|_| Error::Operation)? {
                check()?;
                if entries.len() + pending.len() + children.len() + 1 >= MAX_ENTRIES {
                    return Err(Error::TooMany);
                }
                children.push(child.map_err(|_| Error::Operation)?.path());
            }
            children.sort();
            pending.extend(children.into_iter().rev());
        }
        entries.push(Entry {
            path,
            directory: metadata.is_dir(),
            size: metadata.len(),
        });
    }
    Ok(entries)
}

pub(super) fn copy(source: &Path, destination: &Path) -> Result<()> {
    let entries = scan(source)?;
    let parent = destination.parent().ok_or(Error::Path)?;
    #[cfg(target_os = "macos")]
    super::super::project_editor::macos_staging::check_parent(parent, true)
        .map_err(|_| Error::Operation)?;
    let staging = tempfile::tempdir_in(parent).map_err(|_| Error::Operation)?;
    let staged = staging.path().join("entry");
    for entry in entries {
        super::paths::resolve(source, &super::execution_path(&entry.path))?;
        let relative = entry.path.strip_prefix(source).map_err(|_| Error::Path)?;
        // Joining an empty path adds a directory separator, invalid for a single file.
        let target = if relative.as_os_str().is_empty() {
            staged.clone()
        } else {
            staged.join(relative)
        };
        if entry.directory {
            fs::create_dir(&target).map_err(|_| Error::Operation)?;
        } else {
            #[cfg(target_os = "macos")]
            check_copy_flags(&entry.path)?;
            fs::copy(&entry.path, &target).map_err(|_| Error::Operation)?;
        }
    }
    publish(&staged, destination)
}

// APFS clones these flags onto a new file. A locked staging file cannot be renamed or
// removed, even by TempDir's cleanup. Refuse it before cloning, without clearing any flags.
#[cfg(target_os = "macos")]
fn check_copy_flags(path: &Path) -> Result<()> {
    use std::os::macos::fs::MetadataExt;

    let metadata = fs::symlink_metadata(path).map_err(|_| Error::Operation)?;
    if !metadata.is_file() || metadata.st_flags() & LOCK_FLAGS != 0 {
        return Err(Error::Operation);
    }
    Ok(())
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn publish(staged: &Path, destination: &Path) -> Result<()> {
    use rustix::fs::{renameat_with, RenameFlags, CWD};

    // Another application may have created the chosen name while the copy was being staged.
    renameat_with(CWD, staged, CWD, destination, RenameFlags::NOREPLACE).map_err(|error| {
        if error == rustix::io::Errno::EXIST {
            Error::Exists
        } else {
            Error::Operation
        }
    })
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn publish(staged: &Path, destination: &Path) -> Result<()> {
    super::paths::require_missing(destination)?;
    fs::rename(staged, destination).map_err(|_| Error::Operation)
}

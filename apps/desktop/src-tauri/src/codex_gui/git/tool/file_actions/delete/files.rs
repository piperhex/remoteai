use super::{validate_file, GitError, Result};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeSet,
    fs,
    io::{self, ErrorKind, Read},
    path::{Path, PathBuf},
    time::SystemTime,
};

#[derive(PartialEq)]
pub(super) struct Fingerprint {
    digest: [u8; 32],
    modified: SystemTime,
    permissions: fs::Permissions,
    #[cfg(unix)]
    identity: (u64, u64),
    #[cfg(windows)]
    created: SystemTime,
}

pub(super) fn fingerprint(path: &Path) -> Result<Option<Fingerprint>> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(GitError::File),
    };
    let mut hash = Sha256::new();
    if meta.is_symlink() {
        hash.update(b"link");
        let link = fs::read_link(path).map_err(|_| GitError::Changed)?;
        hash.update(link.as_os_str().as_encoded_bytes());
    } else if meta.is_file() {
        hash.update(b"file");
        let file = open_file(path).map_err(|_| GitError::Changed)?;
        let mut stream = file.take(meta.len().saturating_add(1));
        let size = io::copy(&mut stream, &mut hash).map_err(|_| GitError::Changed)?;
        if size != meta.len() {
            return Err(GitError::Changed);
        }
    } else {
        return Err(GitError::File);
    }
    Ok(Some(Fingerprint {
        digest: hash.finalize().into(),
        modified: meta.modified().map_err(|_| GitError::File)?,
        permissions: meta.permissions(),
        #[cfg(unix)]
        identity: {
            use std::os::unix::fs::MetadataExt;
            (meta.dev(), meta.ino())
        },
        #[cfg(windows)]
        created: meta.created().map_err(|_| GitError::File)?,
    }))
}

#[cfg(unix)]
fn open_file(path: &Path) -> io::Result<fs::File> {
    use rustix::fs::{open, Mode, OFlags};

    let flags = OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::NONBLOCK;
    Ok(open(path, flags, Mode::empty())?.into())
}

#[cfg(windows)]
fn open_file(path: &Path) -> io::Result<fs::File> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_DELETE, FILE_SHARE_READ,
    };

    // An already-open writer may still be editing this file even after a rename.
    fs::File::options()
        .read(true)
        .share_mode(FILE_SHARE_DELETE | FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
}

pub(super) fn private_directory(git: &Path) -> Result<PathBuf> {
    let mut builder = tempfile::Builder::new();
    builder.prefix("csw-delete-").rand_bytes(16);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(fs::Permissions::from_mode(0o700));
    }
    let directory = builder
        .tempdir_in(git.canonicalize().map_err(|_| GitError::Directory)?)
        .map_err(|_| GitError::Operation)?;
    // Never let TempDir recursively remove a recovery copy, even on unwinding.
    Ok(directory.keep())
}

pub(super) fn withdraw(root: &Path, storage: &Path, path: &str) -> Result<()> {
    let held = storage.join(path);
    fs::create_dir_all(held.parent().ok_or(GitError::Directory)?)
        .map_err(|_| GitError::Operation)?;
    validate_file(root, path)?;
    transfer(root, storage, path, Direction::Withdraw).map_err(|error| match error.kind() {
        ErrorKind::NotFound | ErrorKind::AlreadyExists => GitError::Changed,
        _ => GitError::Operation,
    })
}

pub(super) fn restore(root: &Path, storage: &Path, path: &str) -> Result<()> {
    validate_file(root, path)?;
    transfer(root, storage, path, Direction::Restore).map_err(|_| GitError::Operation)
}

enum Direction {
    Withdraw,
    Restore,
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn transfer(root: &Path, storage: &Path, path: &str, direction: Direction) -> io::Result<()> {
    use super::super::super::changes::worktree_parent;
    use rustix::fs::{renameat_with, RenameFlags, CWD};

    let relative = Path::new(path);
    let parent = worktree_parent(root, relative)?;
    let name = relative.file_name().ok_or(ErrorKind::InvalidInput)?;
    let held = storage.join(path);
    match direction {
        Direction::Withdraw => renameat_with(&parent, name, CWD, held, RenameFlags::NOREPLACE)?,
        Direction::Restore => renameat_with(CWD, held, &parent, name, RenameFlags::NOREPLACE)?,
    }
    Ok(())
}

#[cfg(windows)]
fn transfer(root: &Path, storage: &Path, path: &str, direction: Direction) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::MoveFileExW;

    let wide = |base: &Path| {
        base.join(path)
            .as_os_str()
            .encode_wide()
            .chain([0])
            .collect::<Vec<_>>()
    };
    let worktree = wide(root);
    let held = wide(storage);
    let (from, to) = match direction {
        Direction::Withdraw => (worktree, held),
        Direction::Restore => (held, worktree),
    };
    // SAFETY: both validated, NUL-terminated UTF-16 buffers outlive the call.
    // No replacement or cross-volume copy flag: a recreated name always wins.
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), 0) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

pub(super) fn remove_empty_directories<'a>(storage: &Path, paths: impl Iterator<Item = &'a str>) {
    let mut directories = BTreeSet::from([storage.to_owned()]);
    for path in paths {
        directories.extend(super::super::parents(path).map(|parent| storage.join(parent)));
    }
    for dir in directories.into_iter().rev() {
        if let Err(error) = fs::remove_dir(dir) {
            if !matches!(
                error.kind(),
                ErrorKind::NotFound | ErrorKind::DirectoryNotEmpty
            ) {
                eprintln!("Git delete directory cleanup: {error}");
            }
        }
    }
}

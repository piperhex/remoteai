//! Preserve the resource fork, Finder metadata and access controls without touching the data fork.
//! Darwin's copyfile can skip individual attributes, so success alone is insufficient.
use super::super::macos_staging::acl;
use super::{File, GuiError, Metadata, Path, Result};
use rustix::fs::{accessat, fgetxattr, flistxattr, Access, AtFlags, CWD};
use std::{
    ffi::CStr,
    fs::OpenOptions,
    io,
    os::{fd::AsRawFd, macos::fs::MetadataExt, unix::fs::OpenOptionsExt},
    ptr,
};

const LOCKED: u32 = libc::UF_IMMUTABLE | libc::SF_IMMUTABLE | libc::UF_APPEND | libc::SF_APPEND;
const ATTRIBUTE_LIMIT: usize = 256 * 1024;
const FORK_CHUNK: usize = 64 * 1024;
const RESOURCE_FORK: &CStr = c"com.apple.ResourceFork";

pub(super) fn same_version(before: &Metadata, after: &Metadata) -> bool {
    // A metadata-only edit can leave both the SHA-256 of the data fork and the mtime unchanged.
    before.st_dev() == after.st_dev()
        && before.st_ino() == after.st_ino()
        && before.len() == after.len()
        && before.modified().ok() == after.modified().ok()
        && before.st_ctime() == after.st_ctime()
        && before.st_ctime_nsec() == after.st_ctime_nsec()
}

pub(super) fn open(path: &Path, before: &Metadata) -> Result<File> {
    // Never transfer privileged execution bits to edited contents or install compression metadata
    // that describes a different data fork. Locked inodes must not be copied onto a disposable file.
    if before.st_flags() & (LOCKED | libc::UF_COMPRESSED) != 0
        || before.st_mode() & u32::from(libc::S_ISUID | libc::S_ISGID) != 0
    {
        return Err(GuiError::ProjectFileWrite);
    }
    // Check effective write access (including ACLs) without modifying or truncating the source.
    let source = OpenOptions::new()
        .read(true)
        .write(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .map_err(|_| GuiError::ProjectFileWrite)?;
    if !same_version(before, &source.metadata().map_err(|_| GuiError::FileRead)?) {
        return Err(GuiError::ProjectFileConflict);
    }
    // Darwin's _DELETE_OK, _REXT_OK and _RPERM_OK. Never silently omit inaccessible attributes
    // or install an ACL that would make failed staging impossible to unlink.
    const REQUIRED: Access = Access::from_bits_retain((1 << 12) | (1 << 17) | (1 << 19));
    accessat(CWD, path, REQUIRED, AtFlags::SYMLINK_NOFOLLOW)
        .map_err(|_| GuiError::ProjectFileWrite)?;
    Ok(source)
}

pub(super) fn prepare(source: &File, before: &Metadata, staged: &File) -> Result<()> {
    if !same_version(before, &source.metadata().map_err(|_| GuiError::FileRead)?) {
        return Err(GuiError::ProjectFileConflict);
    }
    copy_and_verify(source, staged, before).map_err(|_| GuiError::ProjectFileWrite)
}

fn copy_and_verify(source: &File, staged: &File, before: &Metadata) -> io::Result<()> {
    let modified = staged.metadata()?.modified()?;
    // SAFETY: both descriptors remain open and distinct for the call. Null requests default state.
    let status = unsafe {
        libc::fcopyfile(
            source.as_raw_fd(),
            staged.as_raw_fd(),
            ptr::null_mut(),
            libc::COPYFILE_METADATA,
        )
    };
    if status != 0 {
        return Err(io::Error::last_os_error());
    }
    // COPYFILE_STAT restores the old mtime. The edited data must keep its new modification time.
    staged.set_modified(modified)?;
    let after = staged.metadata()?;
    if before.st_mode() != after.st_mode()
        || before.st_uid() != after.st_uid()
        || before.st_gid() != after.st_gid()
        || before.st_flags() != after.st_flags()
        || acl(source)? != acl(staged)?
    {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    verify_attributes(source, staged)
}

// The desktop and standalone editor pin different rustix versions. An empty Rust buffer
// queries the length in one and always returns zero in the other. Use Darwin's explicit
// null pointer query for both the list and each value, including a zero-length attribute.
fn attribute_size(file: &File, name: Option<&CStr>) -> io::Result<usize> {
    // SAFETY: the descriptor and optional NUL-terminated name remain valid, and the null
    // output with length zero asks Darwin for the size without writing to memory.
    let length = unsafe {
        match name {
            Some(name) => {
                libc::fgetxattr(file.as_raw_fd(), name.as_ptr(), ptr::null_mut(), 0, 0, 0)
            }
            None => libc::flistxattr(file.as_raw_fd(), ptr::null_mut(), 0, 0),
        }
    };
    usize::try_from(length).map_err(|_| io::Error::last_os_error())
}

fn verify_attributes(source: &File, staged: &File) -> io::Result<()> {
    let size = attribute_size(source, None)?;
    if size > ATTRIBUTE_LIMIT {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let mut names = vec![0; size];
    if flistxattr(source, &mut names)? != size {
        return Err(io::ErrorKind::InvalidData.into());
    }
    for name in names.split_inclusive(|byte| *byte == 0) {
        let name = CStr::from_bytes_with_nul(name).map_err(|_| io::ErrorKind::InvalidData)?;
        let bytes = attribute_size(source, Some(name))?;
        if attribute_size(staged, Some(name))? != bytes {
            return Err(io::ErrorKind::InvalidData.into());
        }
        if name == RESOURCE_FORK {
            verify_fork(source, staged, bytes)?;
        } else if bytes > ATTRIBUTE_LIMIT
            || attribute(source, name, bytes)? != attribute(staged, name, bytes)?
        {
            return Err(io::ErrorKind::InvalidData.into());
        }
    }
    Ok(())
}

fn attribute(file: &File, name: &CStr, size: usize) -> io::Result<Vec<u8>> {
    let mut buffer = vec![0; size];
    if fgetxattr(file, name, &mut buffer)? != size {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(buffer)
}

fn verify_fork(source: &File, staged: &File, size: usize) -> io::Result<()> {
    let mut left = vec![0; FORK_CHUNK];
    let mut right = vec![0; FORK_CHUNK];
    for start in (0..size).step_by(FORK_CHUNK) {
        let offset = u32::try_from(start).map_err(|_| io::ErrorKind::InvalidData)?;
        let count = (size - start).min(FORK_CHUNK);
        read_fork(source, offset, &mut left[..count])?;
        read_fork(staged, offset, &mut right[..count])?;
        if left[..count] != right[..count] {
            return Err(io::ErrorKind::InvalidData.into());
        }
    }
    Ok(())
}

fn read_fork(file: &File, offset: u32, bytes: &mut [u8]) -> io::Result<()> {
    // SAFETY: the descriptor and NUL-terminated name outlive the call, and the writable slice
    // covers the requested length. Darwin supports a nonzero position for the resource fork only.
    let count = unsafe {
        libc::fgetxattr(
            file.as_raw_fd(),
            RESOURCE_FORK.as_ptr(),
            bytes.as_mut_ptr().cast(),
            bytes.len(),
            offset,
            0,
        )
    };
    if count != bytes.len() as isize {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use rustix::fs::{fsetxattr, XattrFlags};

    #[test]
    fn rejects_missing_or_same_length_corruption_even_in_the_last_fork_chunk() {
        let source = tempfile::tempfile().unwrap();
        let staged = tempfile::tempfile().unwrap();
        for (name, length) in [
            (c"org.remoteai.verification", 8),
            (RESOURCE_FORK, FORK_CHUNK * 2 + 1),
        ] {
            let mut bytes = vec![10; length];
            fsetxattr(&source, name, &bytes, XattrFlags::empty()).unwrap();
            assert!(verify_attributes(&source, &staged).is_err());
            bytes[length - 1] = 11;
            fsetxattr(&staged, name, &bytes, XattrFlags::empty()).unwrap();
            assert!(verify_attributes(&source, &staged).is_err());
            fsetxattr(&source, name, &bytes, XattrFlags::empty()).unwrap();
            verify_attributes(&source, &staged).unwrap();
        }
    }
}

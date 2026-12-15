//! Check macOS rollback permissions before creating temporary project entries.
use rustix::fs::{accessat, Access, AtFlags};
use std::{
    fs::{File, OpenOptions},
    io,
    os::{fd::AsRawFd, unix::fs::OpenOptionsExt},
    path::Path,
    ptr,
};

/// A directory can allow creation but deny removal, including through an inherited ACL.
/// A file save uses one sibling. A copy also needs to remove the temporary directory tree.
pub(in crate::codex_gui) fn check_parent(parent: &Path, tree: bool) -> io::Result<()> {
    let directory = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW)
        .open(parent)?;
    // Darwin _RMFILE_OK and _RPERM_OK. Ask the kernel about removing children, not the parent.
    const CLEANUP: Access = Access::from_bits_retain((1 << 14) | (1 << 19));
    accessat(&directory, ".", CLEANUP, AtFlags::SYMLINK_NOFOLLOW)?;
    let security = acl(&directory)?;
    if entries(&security)?
        .iter()
        .any(|ace| denies_cleanup(ace[4], ace[5], tree))
    {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(())
}

/// A 0600 temporary file can still inherit access from its parent. Only write the draft
/// if it has no ACL or the same access rules as the original, even before fcopyfile.
pub(super) fn check_inheritance(path: &Path, staged: &File) -> io::Result<()> {
    let inherited = acl(staged)?;
    if !entries(&inherited)?.is_empty() {
        let original = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(path)?;
        if acl(&original)? != inherited {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
    }
    Ok(())
}

// ATTR_CMN_EXTENDED_SECURITY is one attrreference_t followed by Darwin's kauth_filesec.
// Validate the entire native-endian layout before looking at inheritance flags.
fn entries(data: &[u32]) -> io::Result<&[[u32; 6]]> {
    let [size, 8, length, security @ ..] = data else {
        return Err(io::ErrorKind::InvalidData.into());
    };
    if *size as usize != size_of_val(data) || *length as usize != size_of_val(security) {
        return Err(io::ErrorKind::InvalidData.into());
    }
    // A missing ACL has no payload. Otherwise: magic, two GUIDs, entry count and ACL flags.
    // A kauth_ace consists of a four-word GUID followed by flags and rights.
    const FILESEC_MAGIC: u32 = 0x012c_c16d;
    if security.is_empty() {
        return Ok(&[]);
    }
    let (header, list) = security
        .split_first_chunk::<11>()
        .ok_or(io::ErrorKind::InvalidData)?;
    let (entries, remainder) = list.as_chunks::<6>();
    if header[0] != FILESEC_MAGIC || entries.len() != header[9] as usize || !remainder.is_empty() {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(entries)
}

// sys/kauth.h and sys/acl.h. A newly inherited denial can block cleanup even when the
// parent is writable. Fail closed rather than modifying ACLs or guessing group membership.
fn denies_cleanup(flags: u32, rights: u32, tree: bool) -> bool {
    const KIND: u32 = 0xf;
    const DENY: u32 = 2;
    const FILE_INHERIT: u32 = 1 << 5;
    const DIRECTORY_INHERIT: u32 = 1 << 6;
    const DELETE: u32 = 1 << 4;
    const LIST_SEARCH_DELETE_CHILD: u32 = (1 << 1) | (1 << 3) | (1 << 6);
    flags & KIND == DENY
        && ((flags & FILE_INHERIT != 0 && rights & DELETE != 0)
            || (tree
                && flags & DIRECTORY_INHERIT != 0
                && rights & (DELETE | LIST_SEARCH_DELETE_CHILD) != 0))
}

pub(super) fn acl(file: &File) -> io::Result<Vec<u32>> {
    let mut attributes = libc::attrlist {
        bitmapcount: libc::ATTR_BIT_MAP_COUNT,
        reserved: 0,
        commonattr: libc::ATTR_CMN_EXTENDED_SECURITY,
        volattr: 0,
        dirattr: 0,
        fileattr: 0,
        forkattr: 0,
    };
    // Darwin limits extended ACLs to 128 entries. Compare the kernel's packed representation,
    // including inheritance and order, without translating UUIDs to account names.
    let mut data = vec![0u32; 2048];
    let capacity = std::mem::size_of_val(data.as_slice());
    // SAFETY: the request is initialized and the aligned output buffer covers exactly capacity bytes.
    let status = unsafe {
        libc::fgetattrlist(
            file.as_raw_fd(),
            ptr::from_mut(&mut attributes).cast(),
            data.as_mut_ptr().cast(),
            capacity,
            libc::FSOPT_REPORT_FULLSIZE,
        )
    };
    if status != 0 {
        return Err(io::Error::last_os_error());
    }
    let size = data[0] as usize;
    if size < size_of::<u32>() + size_of::<libc::attrreference_t>() || size > capacity {
        return Err(io::ErrorKind::InvalidData.into());
    }
    data.truncate(size.div_ceil(size_of::<u32>()));
    Ok(data)
}

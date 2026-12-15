//! Walk relative to directory handles. A replaced ancestor cannot redirect an unlink through a link.
use super::{failure, tree::MAX_ENTRIES, Error, Path, Result};
use rustix::{
    fd::OwnedFd,
    fs::{
        accessat, fstat, openat, statat, unlinkat, Access, AtFlags, Dev, Dir, FileType, Mode,
        OFlags, Stat, CWD,
    },
    io::{fcntl_dupfd_cloexec, Errno},
};
use std::{
    ffi::{OsStr, OsString},
    os::unix::ffi::OsStrExt,
};

const DIRECTORY: OFlags = OFlags::RDONLY
    .union(OFlags::DIRECTORY)
    .union(OFlags::NOFOLLOW)
    .union(OFlags::CLOEXEC);

struct Item {
    parent: Option<usize>,
    name: OsString,
    inode: u64,
    directory: bool,
}

pub(super) struct Plan<'a> {
    root: OwnedFd,
    parent: &'a Path,
    parent_inode: u64,
    device: Dev,
    items: Vec<Item>,
}

fn delete_error(error: Errno) -> Error {
    match error {
        Errno::ACCESS | Errno::PERM | Errno::ROFS => Error::DeleteDenied,
        _ => Error::Operation,
    }
}

fn directory(parent: &OwnedFd, name: &OsStr) -> Result<OwnedFd> {
    openat(parent, name, DIRECTORY, Mode::empty()).map_err(delete_error)
}

fn open_parent(root: &OwnedFd, relative: &Path) -> Result<OwnedFd> {
    let mut fd = fcntl_dupfd_cloexec(root, 0).map_err(delete_error)?;
    for component in relative {
        fd = directory(&fd, component)?;
    }
    Ok(fd)
}

impl<'a> Plan<'a> {
    pub(super) fn new(root: &Path, source: &'a Path) -> Result<Self> {
        let relative = source.strip_prefix(root).map_err(|_| Error::Path)?;
        let parent = relative.parent().ok_or(Error::Root)?;
        let root = openat(CWD, root, DIRECTORY, Mode::empty()).map_err(delete_error)?;
        let base = open_parent(&root, parent)?;
        let stat = fstat(&base).map_err(delete_error)?;
        let mut plan = Self {
            root,
            parent,
            parent_inode: stat.st_ino,
            device: stat.st_dev,
            items: Vec::new(),
        };
        let name = relative.file_name().ok_or(Error::Root)?;
        let item = plan.inspect(&base, None, name)?;
        plan.items.push(item);
        let mut index = 0;
        while index < plan.items.len() {
            if plan.items[index].directory {
                plan.scan_children(index)?;
            }
            index += 1;
        }
        Ok(plan)
    }

    fn inspect(&self, fd: &OwnedFd, parent: Option<usize>, name: &OsStr) -> Result<Item> {
        let stat = statat(fd, name, AtFlags::SYMLINK_NOFOLLOW).map_err(delete_error)?;
        let directory = match FileType::from_raw_mode(stat.st_mode) {
            FileType::Directory => true,
            FileType::RegularFile => false,
            _ => return Err(Error::Link),
        };
        if stat.st_dev != self.device {
            return Err(Error::Path);
        }
        check_delete(fd, name, &stat)?;
        Ok(Item {
            parent,
            name: name.to_owned(),
            inode: stat.st_ino,
            directory,
        })
    }

    fn scan_children(&mut self, index: usize) -> Result<()> {
        let fd = self.open_directory(Some(index))?;
        let children = Dir::read_from(&fd).map_err(delete_error)?;
        let start = self.items.len();
        for child in children {
            let entry = child.map_err(delete_error)?;
            let name = entry.file_name().to_bytes();
            if matches!(name, b"." | b"..") {
                continue;
            }
            if self.items.len() >= MAX_ENTRIES {
                return Err(Error::TooMany);
            }
            let item = self.inspect(&fd, Some(index), OsStr::from_bytes(name))?;
            self.items.push(item);
        }
        self.items[start..].sort_unstable_by(|a, b| a.name.cmp(&b.name));
        Ok(())
    }

    // Keep the number of open descriptors bounded even for wide or deeply nested trees.
    fn open_directory(&self, mut parent: Option<usize>) -> Result<OwnedFd> {
        let mut ancestors = Vec::new();
        while let Some(index) = parent {
            let item = &self.items[index];
            ancestors.push(item);
            parent = item.parent;
        }
        // The selected parent itself may have moved since preflight. Reopen it from the project.
        let mut fd = open_parent(&self.root, self.parent)?;
        let base = fstat(&fd).map_err(delete_error)?;
        if base.st_dev != self.device || base.st_ino != self.parent_inode {
            return Err(Error::Path);
        }
        for item in ancestors.into_iter().rev() {
            fd = directory(&fd, &item.name)?;
            let stat = fstat(&fd).map_err(delete_error)?;
            if stat.st_dev != self.device || stat.st_ino != item.inode {
                return Err(Error::Path);
            }
        }
        Ok(fd)
    }

    pub(super) fn execute(self) -> Result<()> {
        // Parents precede their children. Reverse order removes only empty directories, never new arrivals.
        let mut cached = None;
        for (removed, item) in self.items.iter().rev().enumerate() {
            self.remove(item, &mut cached)
                .map_err(|error| failure(error, removed))?;
        }
        Ok(())
    }

    fn remove(&self, item: &Item, cached: &mut Option<(Option<usize>, OwnedFd)>) -> Result<()> {
        if cached
            .as_ref()
            .is_none_or(|(parent, _)| *parent != item.parent)
        {
            *cached = Some((item.parent, self.open_directory(item.parent)?));
        }
        let (_, fd) = cached.as_ref().ok_or(Error::Operation)?;
        let current = self.inspect(fd, item.parent, &item.name)?;
        if current.inode != item.inode || current.directory != item.directory {
            return Err(Error::Path);
        }
        let flags = if item.directory {
            AtFlags::REMOVEDIR
        } else {
            AtFlags::empty()
        };
        unlinkat(fd, &item.name, flags).map_err(delete_error)
    }
}

#[cfg(target_os = "macos")]
fn check_delete(fd: &OwnedFd, name: &OsStr, stat: &Stat) -> Result<()> {
    // Darwin's _DELETE_OK checks the ACL on the item and the containing directory.
    const DELETE_OK: Access = Access::from_bits_retain(1 << 12);
    if stat.st_flags & super::tree::LOCK_FLAGS != 0 {
        return Err(Error::Locked);
    }
    accessat(fd, name, DELETE_OK, AtFlags::SYMLINK_NOFOLLOW).map_err(delete_error)
}

#[cfg(not(target_os = "macos"))]
fn check_delete(fd: &OwnedFd, _: &OsStr, _: &Stat) -> Result<()> {
    accessat(
        fd,
        ".",
        Access::WRITE_OK | Access::EXEC_OK,
        AtFlags::empty(),
    )
    .map_err(delete_error)
}

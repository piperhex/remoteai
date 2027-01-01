use super::super::{output, run};
use super::{validate_path, GitError, Result};
use crate::codex_gui::platform::execution_path;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{fs, io, path::Path};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Changes {
    pub root: String,
    pub branch: Option<String>,
    pub head: Option<String>,
    #[serde(skip)]
    index_stamp: String,
    pub files: Vec<Change>,
    pub integration: Option<super::integration::Integration>,
    pub update_backup: Option<super::update_backup::Backup>,
}

impl Changes {
    /// Recheck a selected path after reading its bytes, without another repository-wide status.
    pub(super) fn file_version(&self, root: &Path, file: &Change, worktree: &str) -> String {
        let mut hash = Sha256::new();
        if file.unstage_on_delete {
            hash.update(b"unstage-on-delete");
        }
        if file.submodule {
            hash.update(format!("{:?}", file.index_gitlink));
            if file.reference_changed.is_some() {
                hash.update(format!("{:?}", file.worktree_gitlink));
            }
        }
        hash.update(format!(
            "{:?}:{:?}:{}:{}:{}:{}",
            self.head, self.branch, self.index_stamp, file.status, file.path, worktree
        ));
        if let Some(original) = &file.original_path {
            hash.update(stamp(&root.join(original)));
        }
        format!("{:x}", hash.finalize())
    }

    /// Saving can make a file disappear from git status. Keep the next save tied to the
    /// same checkout, index, regular file and bytes even when there is no longer a row.
    pub(super) fn editor_version(&self, root: &Path, path: &str, revision: &str) -> String {
        static SESSION: std::sync::OnceLock<uuid::Uuid> = std::sync::OnceLock::new();
        let mut hash = Sha256::new();
        hash.update(SESSION.get_or_init(uuid::Uuid::new_v4).as_bytes());
        hash.update(format!(
            "{root:?}:{:?}:{:?}:{}:{path:?}:{}:{revision:?}",
            self.head,
            self.branch,
            self.index_stamp,
            stamp(&root.join(path))
        ));
        format!("edit:{:x}", hash.finalize())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Change {
    pub path: String,
    pub original_path: Option<String>,
    pub status: String,
    pub conflict: bool,
    pub version: String,
    #[cfg(unix)]
    #[serde(skip)]
    check_contents: bool,
    pub submodule: bool,
    /// Only offered by hosts that can remove an unchanged addition in the same delete operation.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub unstage_on_delete: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reference_changed: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub index_gitlink: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub worktree_gitlink: Option<String>,
}

/// A newly added file has no history, even if an unrelated deletion has the same name.
pub(super) struct DiffBase {
    pub path: String,
    pub commit: Option<String>,
}

impl Change {
    pub(super) fn diff_base(&self, head: Option<&str>) -> DiffBase {
        let new = self.status == "??" || self.status.starts_with('A');
        DiffBase {
            path: self.original_path.as_ref().unwrap_or(&self.path).clone(),
            commit: head.filter(|_| !new).map(str::to_owned),
        }
    }
}

pub(super) fn head(root: &Path) -> Option<String> {
    output(root, &["rev-parse", "--verify", "HEAD"]).ok()
}

pub(super) fn read(root: &Path) -> Result<Changes> {
    let result = run(
        root,
        // Polling must not rewrite index timestamps and invalidate pending confirmation snapshots.
        &[
            "--no-optional-locks",
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
            "--ignore-submodules=none",
            "--find-renames",
        ],
    )?;
    if !result.status.success() {
        return Err(GitError::Repository);
    }
    let head = head(root);
    let branch = super::branches::current(root);
    let index = output(
        root,
        &["rev-parse", "--path-format=absolute", "--git-path", "index"],
    )?;
    let mut state = Changes {
        root: execution_path(root),
        branch,
        head,
        index_stamp: stamp(Path::new(&index)),
        files: Vec::new(),
        integration: super::integration::read(root)?,
        update_backup: super::update_backup::read(root)?,
    };
    let metadata = super::repositories::index_metadata(root)?;
    let files = parse(&result.stdout)?;
    #[cfg(unix)]
    let files = select_content_checks(files);
    state.files = files
        .into_iter()
        .map(|mut file| {
            file.submodule = metadata.links.contains_key(&file.path);
            file.unstage_on_delete =
                file.status == "A " && !file.submodule && !metadata.unchecked.contains(&file.path);
            if file.submodule {
                file.index_gitlink = metadata.links.get(&file.path).cloned().flatten();
            }
            if file.submodule && super::repositories::initialized(root, &file.path) {
                let child_head = self::head(&root.join(&file.path));
                let recorded = output(
                    root,
                    &["rev-parse", "--verify", &format!("HEAD:{}", file.path)],
                )
                .ok();
                // A checkout can return to the old parent revision while the index still pins a
                // different one. Such a staged change must remain selectable and versioned.
                file.reference_changed =
                    Some(child_head != recorded || file.index_gitlink != recorded);
                file.worktree_gitlink = child_head;
            }
            // Keep the rest of the status usable if this entry cannot be inspected.
            // A destructive delete requires a successful read of the stronger stamp.
            let worktree =
                file_stamp(root, &file).unwrap_or_else(|_| stamp(&root.join(&file.path)));
            file.version = state.file_version(root, &file, &worktree);
            file
        })
        .collect();
    Ok(state)
}

fn stamp(path: &Path) -> String {
    match fs::symlink_metadata(path) {
        Ok(meta) => format!(
            "{}:{:?}:{:?}",
            meta.len(),
            meta.modified(),
            meta.file_type()
        ),
        Err(error) => format!("{:?}", error.kind()),
    }
}

/// An editor can preserve length and mtime, even when Git still reports the same
/// status. Include file identity and the filesystem change time without reading
/// the contents of every changed or untracked file during a panel refresh.
pub(super) fn file_stamp(root: &Path, file: &Change) -> Result<String> {
    match metadata_stamp(root, file) {
        Ok(stamp) => Ok(stamp),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok("missing".to_owned()),
        Err(_) => Err(GitError::File),
    }
}

#[cfg(unix)]
fn metadata_stamp(root: &Path, file: &Change) -> io::Result<String> {
    use std::os::unix::fs::MetadataExt;

    let meta = fs::symlink_metadata(root.join(&file.path))?;
    let mut stamp = format!(
        "{}:{}:{}:{}:{}:{}:{}:{}",
        meta.dev(),
        meta.ino(),
        meta.mode(),
        meta.len(),
        meta.mtime(),
        meta.mtime_nsec(),
        meta.ctime(),
        meta.ctime_nsec()
    );
    if file.check_contents && meta.is_file() && meta.len() <= MAX_CONTENT_BYTES {
        let digest = content_digest(root, Path::new(&file.path), &meta)?;
        stamp.push_str(&format!(":{digest:x}"));
    }
    Ok(stamp)
}

// Some Unix filesystems reuse ctime for successive writes in one clock tick.
// Restrict panel reads to 64 regular files and 1 MiB total, regardless of repo size.
#[cfg(unix)]
const MAX_CONTENT_FILES: usize = 64;
#[cfg(unix)]
const MAX_CONTENT_BYTES: u64 = 16 * 1024;

#[cfg(unix)]
fn select_content_checks(mut files: Vec<Change>) -> Vec<Change> {
    // Choose by name, never by response order or the later deletion subset.
    let mut by_path: Vec<_> = files.iter_mut().collect();
    if by_path.len() > MAX_CONTENT_FILES {
        by_path.select_nth_unstable_by(MAX_CONTENT_FILES, |left, right| {
            (&left.path, &left.status).cmp(&(&right.path, &right.status))
        });
    }
    for file in by_path.into_iter().take(MAX_CONTENT_FILES) {
        file.check_contents = true;
    }
    files
}

#[cfg(unix)]
pub(super) fn worktree_parent(root: &Path, relative: &Path) -> io::Result<rustix::fd::OwnedFd> {
    use rustix::fs::{open, openat, Mode, OFlags};

    // Both content reads and moves must stay under the pinned worktree, even
    // if another process substitutes a symlink for an ancestor directory.
    let flags = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC | OFlags::NOFOLLOW;
    let mut parent = open(root, flags, Mode::empty())?;
    for part in relative.parent().ok_or(io::ErrorKind::InvalidInput)? {
        parent = openat(&parent, part, flags, Mode::empty())?;
    }
    Ok(parent)
}

#[cfg(unix)]
fn content_digest(
    root: &Path,
    relative: &Path,
    meta: &fs::Metadata,
) -> io::Result<sha2::digest::Output<Sha256>> {
    use rustix::fs::{openat, Mode, OFlags};
    use std::{io::Read, os::unix::fs::MetadataExt};

    let parent = worktree_parent(root, relative)?;
    let name = relative.file_name().ok_or(io::ErrorKind::InvalidInput)?;
    let flags = OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::NONBLOCK;
    let file = fs::File::from(openat(&parent, name, flags, Mode::empty())?);
    let opened = file.metadata()?;
    if !opened.is_file() || (opened.dev(), opened.ino()) != (meta.dev(), meta.ino()) {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let mut digest = Sha256::new();
    if io::copy(&mut file.take(meta.len()), &mut digest)? != meta.len() {
        return Err(io::ErrorKind::UnexpectedEof.into());
    }
    Ok(digest.finalize())
}

#[cfg(windows)]
fn metadata_stamp(root: &Path, change: &Change) -> io::Result<String> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::{
        FileBasicInfo, GetFileInformationByHandle, GetFileInformationByHandleEx,
        BY_HANDLE_FILE_INFORMATION, FILE_BASIC_INFO, FILE_FLAG_BACKUP_SEMANTICS,
        FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES,
    };

    let file = fs::File::options()
        .access_mode(FILE_READ_ATTRIBUTES)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS)
        .open(root.join(&change.path))?;
    let handle = file.as_raw_handle();
    let mut identity = BY_HANDLE_FILE_INFORMATION::default();
    let mut times = FILE_BASIC_INFO::default();
    // SAFETY: the file owns a live handle for both calls. Both outputs are
    // writable and match the requested information class and buffer size.
    let success = unsafe {
        GetFileInformationByHandle(handle, &mut identity) != 0
            && GetFileInformationByHandleEx(
                handle,
                FileBasicInfo,
                (&raw mut times).cast(),
                std::mem::size_of::<FILE_BASIC_INFO>() as u32,
            ) != 0
    };
    if !success {
        return Err(io::Error::last_os_error());
    }
    Ok(format!(
        "{}:{}:{}:{}:{}:{}:{}:{}:{}",
        identity.dwVolumeSerialNumber,
        identity.nFileIndexHigh,
        identity.nFileIndexLow,
        identity.nFileSizeHigh,
        identity.nFileSizeLow,
        times.FileAttributes,
        times.CreationTime,
        times.LastWriteTime,
        times.ChangeTime
    ))
}

pub(super) fn parse(bytes: &[u8]) -> Result<Vec<Change>> {
    let text = std::str::from_utf8(bytes).map_err(|_| GitError::File)?;
    let mut records = text.split('\0').filter(|line| !line.is_empty());
    let mut files = Vec::new();
    while let Some(record) = records.next() {
        if record.len() < 4 || !record.is_char_boundary(3) {
            return Err(GitError::File);
        }
        let status = &record[..2];
        let name = &record[3..];
        // Git marks an embedded untracked repository as a directory, even with -uall.
        let path = if status == "??" {
            name.strip_suffix('/').unwrap_or(name)
        } else {
            name
        };
        validate_path(path)?;
        let original_path = if status.contains(['R', 'C']) {
            let original = records.next().ok_or(GitError::File)?;
            validate_path(original)?;
            Some(original.to_owned())
        } else {
            None
        };
        files.push(Change {
            path: path.to_owned(),
            original_path,
            status: status.to_owned(),
            conflict: status.contains('U') || matches!(status, "AA" | "DD"),
            version: String::new(),
            #[cfg(unix)]
            check_contents: false,
            submodule: false,
            unstage_on_delete: false,
            reference_changed: None,
            index_gitlink: None,
            worktree_gitlink: None,
        });
    }
    Ok(files)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    #[test]
    fn content_budget_is_bounded_and_independent_of_porcelain_order() {
        let mut records: Vec<_> = (0..MAX_CONTENT_FILES * 2)
            .map(|index| format!("?? item-{index:03}\0"))
            .collect();
        let checked_paths = |records: &[String]| {
            select_content_checks(parse(records.concat().as_bytes()).unwrap())
                .into_iter()
                .filter(|file| file.check_contents)
                .map(|file| file.path)
                .collect::<std::collections::BTreeSet<_>>()
        };
        let first = checked_paths(&records);
        assert_eq!(first.len(), MAX_CONTENT_FILES);
        records.reverse();
        assert_eq!(first, checked_paths(&records));
    }

    #[test]
    fn content_checks_skip_large_files_and_links_and_refuse_redirected_parents() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("outside"), "private").unwrap();
        symlink(outside.path(), root.join("redirect")).unwrap();
        symlink(outside.path().join("outside"), root.join("link")).unwrap();
        fs::File::create(root.join("large"))
            .unwrap()
            .set_len(MAX_CONTENT_BYTES + 1)
            .unwrap();
        fs::write(root.join("small"), "contents").unwrap();
        let mut rows = select_content_checks(
            parse(b"?? large\0?? link\0?? small\0?? redirect/outside\0").unwrap(),
        );
        for file in &mut rows[..3] {
            let checked = metadata_stamp(root, file).unwrap();
            file.check_contents = false;
            let metadata = metadata_stamp(root, file).unwrap();
            assert_eq!(checked != metadata, file.path == "small");
        }
        assert!(metadata_stamp(root, &rows[3]).is_err());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_fifo_is_never_opened_for_status_content() {
        use rustix::fs::{mkfifoat, Mode, CWD};
        let dir = tempfile::tempdir().unwrap();
        mkfifoat(CWD, dir.path().join("pipe"), Mode::RUSR | Mode::WUSR).unwrap();
        let mut files = select_content_checks(parse(b"?? pipe\0").unwrap());
        let checked = metadata_stamp(dir.path(), &files[0]).unwrap();
        files[0].check_contents = false;
        assert_eq!(checked, metadata_stamp(dir.path(), &files[0]).unwrap());
    }
}

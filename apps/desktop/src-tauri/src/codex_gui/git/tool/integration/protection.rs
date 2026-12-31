//! Check only paths Git is about to write. Ignored siblings are not enumerated and no
//! path, file contents or Git control records are included in errors returned to clients.
use super::super::{history, revision, validate_path, GitError, Result};
use std::{
    collections::{BTreeSet, HashSet},
    fs,
    io::ErrorKind,
    path::Path,
};

const KEEP_LOCAL: GitError = GitError::Workspace("client.gitExtras.keepLocal");
const MAX_PATH_BYTES: u64 = 64 * 1024 * 1024;

struct Index {
    files: BTreeSet<String>,
    hidden: HashSet<String>,
}

pub(super) fn names(root: &Path, args: &[&str]) -> Result<String> {
    let (bytes, truncated) = history::bounded(root, args, MAX_PATH_BYTES)?;
    if truncated {
        return Err(GitError::TooManyFiles);
    }
    String::from_utf8(bytes).map_err(|_| GitError::File)
}

fn plain_directory(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // Junctions can report a directory without reporting a symbolic link.
        const REPARSE_POINT: u32 = 0x400;
        if meta.file_attributes() & REPARSE_POINT != 0 {
            return false;
        }
    }
    meta.is_dir() && !meta.file_type().is_symlink()
}

impl Index {
    fn read(root: &Path) -> Result<Self> {
        let raw = names(root, &["ls-files", "-v", "-z"])?;
        let mut files = BTreeSet::new();
        let mut hidden = HashSet::new();
        for row in raw.split_terminator('\0') {
            let (flag, path) = row.split_once(' ').ok_or(GitError::File)?;
            if flag == "S" || flag.as_bytes().first().is_some_and(u8::is_ascii_lowercase) {
                hidden.insert(path.to_owned());
            }
            files.insert(path.to_owned());
        }
        Ok(Self { files, hidden })
    }

    fn require_tracked(&self, path: &str) -> Result<()> {
        if !self.files.contains(path) || self.hidden.contains(path) {
            return Err(KEEP_LOCAL);
        }
        Ok(())
    }

    fn has_children(&self, path: &str) -> bool {
        let prefix = format!("{path}/");
        self.files
            .range(prefix.clone()..)
            .next()
            .is_some_and(|name| name.starts_with(&prefix))
    }

    /// A file replacing a directory may delete the entire directory. Walk only the tree
    /// of known tracked directories, stopping at the first untracked or ignored entry.
    fn replacing_directory(&self, root: &Path, path: &str) -> Result<()> {
        let mut pending = vec![path.to_owned()];
        while let Some(parent) = pending.pop() {
            let children = fs::read_dir(root.join(&parent)).map_err(|_| KEEP_LOCAL)?;
            for item in children {
                let child = item.map_err(|_| KEEP_LOCAL)?;
                let name = child.file_name().into_string().map_err(|_| KEEP_LOCAL)?;
                let relative = format!("{parent}/{name}");
                let metadata = child.path().symlink_metadata().map_err(|_| KEEP_LOCAL)?;
                if !plain_directory(&metadata) {
                    self.require_tracked(&relative)?;
                } else if self.has_children(&relative) {
                    pending.push(relative);
                } else {
                    return Err(KEEP_LOCAL);
                }
            }
        }
        Ok(())
    }

    fn protect(&self, root: &Path, path: &str, gitlink: bool) -> Result<()> {
        validate_path(path)?;
        // Check every ancestor before touching a descendant, including a symlink or file
        // occupying the position of a future directory.
        for end in path.match_indices('/').map(|(i, _)| i).chain([path.len()]) {
            let prefix = &path[..end];
            let metadata = match root.join(prefix).symlink_metadata() {
                Ok(metadata) => metadata,
                Err(e) if e.kind() == ErrorKind::NotFound => return Ok(()),
                Err(_) => return Err(KEEP_LOCAL),
            };
            if !plain_directory(&metadata) {
                return self.require_tracked(prefix);
            }
            if prefix == path && !gitlink {
                return self.replacing_directory(root, path);
            }
        }
        Ok(())
    }
}

/// For known writes (e.g. pending replay steps). Existing ordinary tracked files are
/// permitted. The caller still owns any stricter policy for tracked, dirty content.
pub(in crate::codex_gui::git::tool) fn protect_paths(root: &Path, paths: &[String]) -> Result<()> {
    if paths.is_empty() {
        return Ok(());
    }
    let index = Index::read(root)?;
    for path in paths {
        index.protect(root, path, false)?;
    }
    Ok(())
}

/// Git compares the target tree to tracked working files. Even an ignored file at a
/// target-only path appears as a deletion, without walking unrelated ignored directories.
pub(in crate::codex_gui::git::tool) fn protect_tree(root: &Path, target: &str) -> Result<()> {
    revision::validate_commit(root, target)?;
    let index = Index::read(root)?;
    // A hard reset can rewrite an assume-unchanged file even when its blob is identical
    // in HEAD and the target, and Git's diff would omit it.
    if !index.hidden.is_empty() {
        return Err(GitError::ReviewHiddenFiles);
    }
    let raw = names(
        root,
        &[
            "diff",
            "--raw",
            "-z",
            "--no-renames",
            "--no-ext-diff",
            "--no-textconv",
            "--ignore-submodules=none",
            "--diff-filter=DMTU",
            target,
            "--",
        ],
    )?;
    let mut records = raw.split_terminator('\0');
    while let Some(metadata) = records.next() {
        let path = records.next().ok_or(GitError::File)?;
        if !metadata.starts_with(':') {
            return Err(GitError::File);
        }
        index.protect(root, path, metadata.starts_with(":160000 "))?;
    }
    Ok(())
}

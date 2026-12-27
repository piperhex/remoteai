use super::{GitError, Result};
use crate::codex_gui::git::run;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::{fs, io::Read, path::Path};

const MAX_UNTRACKED_BYTES: u64 = 64 * 1024 * 1024;

#[derive(Clone, Debug, Deserialize, Serialize)]
pub(crate) struct Revision {
    pub id: String,
    pub head: Option<String>,
    pub branch: Option<String>,
    pub dirty: bool,
}

pub(super) fn read(root: &Path) -> Result<Revision> {
    let mut remaining = MAX_UNTRACKED_BYTES;
    let mut revision = read_checkout(root, &mut remaining)?;
    let entries = super::super::repositories::read(root)?;
    if entries.len() == 1 {
        return Ok(revision);
    }
    // Pin every initialized checkout as well as the parent gitlink. A child can be edited
    // twice without changing its parent's porcelain status or any file in the parent diff.
    let mut hash = Sha256::new();
    hash.update(&revision.id);
    let mut visited = BTreeSet::new();
    for child in entries.iter().skip(1) {
        let path = root.join(&child.path);
        hash.update(child.path.as_bytes());
        hash.update([0]);
        if !child.available {
            if path.exists()
                && (!path.symlink_metadata().is_ok_and(|m| m.is_dir())
                    || path
                        .read_dir()
                        .map_err(|_| GitError::ReviewSubmodule)?
                        .next()
                        .is_some())
            {
                return Err(GitError::ReviewSubmodule);
            }
            hash.update(b"uninitialized");
            continue;
        }
        let actual = path.canonicalize().map_err(|_| GitError::ReviewSubmodule)?;
        if actual != path || !visited.insert(actual.clone()) {
            return Err(GitError::ReviewSubmodule);
        }
        let child = read_checkout(&actual, &mut remaining)?;
        revision.dirty |= child.dirty;
        hash.update(child.id);
    }
    revision.id = format!("{:x}", hash.finalize());
    Ok(revision)
}

fn read_checkout(root: &Path, remaining: &mut u64) -> Result<Revision> {
    validate_index(root)?;
    let head = super::super::changes::head(root);
    let mut hash = Sha256::new();
    hash.update(head.as_deref().unwrap_or("unborn"));
    let status = bytes(
        root,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
            "--ignore-submodules=none",
        ],
    )?;
    let index = bytes(root, &["ls-files", "--stage", "-z"])?;
    hash.update(&status);
    hash.update(index);
    hash.update(bytes(
        root,
        &["diff", "--binary", "--no-ext-diff", "--no-textconv"],
    )?);
    hash_untracked(root, &mut hash, remaining)?;
    let branch = super::super::current_branch(root);
    hash.update(branch.as_deref().unwrap_or("detached"));
    Ok(Revision {
        id: format!("{:x}", hash.finalize()),
        head,
        branch,
        dirty: !status.is_empty(),
    })
}

pub(in crate::codex_gui::git::tool) fn validate_index(root: &Path) -> Result<()> {
    // Git diff omits assume-unchanged and skip-worktree paths; never certify an incomplete snapshot.
    let entries = bytes(root, &["ls-files", "-v", "-z"])?;
    if entries.split(|byte| *byte == 0).any(|entry| {
        entry
            .first()
            .is_some_and(|flag| *flag == b'S' || flag.is_ascii_lowercase())
    }) {
        return Err(GitError::ReviewHiddenFiles);
    }
    Ok(())
}

fn bytes(root: &Path, args: &[&str]) -> Result<Vec<u8>> {
    let result = run(root, args)?;
    if !result.status.success() {
        return Err(GitError::Operation);
    }
    Ok(result.stdout)
}

fn hash_untracked(root: &Path, hash: &mut Sha256, remaining: &mut u64) -> Result<()> {
    let list = bytes(root, &["ls-files", "--others", "--exclude-standard", "-z"])?;
    let text = std::str::from_utf8(&list).map_err(|_| GitError::File)?;
    let mapped = super::super::sync::mapped_repositories(root)?;
    for path in text.split('\0').filter(|path| !path.is_empty()) {
        // Mapped nested repositories are fingerprinted separately, including untracked contents.
        if path
            .strip_suffix('/')
            .is_some_and(|dir| mapped.iter().any(|entry| entry == dir))
        {
            continue;
        }
        super::super::validate_path(path)?;
        let file = root.join(path);
        let meta = fs::symlink_metadata(&file).map_err(|_| GitError::File)?;
        if !meta.is_file() || meta.file_type().is_symlink() || meta.len() > *remaining {
            return Err(GitError::ReviewSize);
        }
        if !file
            .canonicalize()
            .map_err(|_| GitError::File)?
            .starts_with(root)
        {
            return Err(GitError::File);
        }
        *remaining -= meta.len();
        hash.update(path.as_bytes());
        hash.update([0]);
        let mut content = Vec::new();
        fs::File::open(file)
            .map_err(|_| GitError::File)?
            .take(meta.len() + 1)
            .read_to_end(&mut content)
            .map_err(|_| GitError::File)?;
        if content.len() as u64 != meta.len() {
            return Err(GitError::ReviewChanged);
        }
        hash.update(Sha256::digest(&content));
    }
    Ok(())
}

//! Private operation state is hashed only. Never include commit messages or sequencer
//! contents in transfer responses, diagnostics, command arguments or error text.
use super::{changes, git_path, run, GitError, Result};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{ErrorKind, Read},
    path::Path,
};

const DIRECTORIES: [&str; 3] = ["rebase-merge", "rebase-apply", "sequencer"];

fn field(hash: &mut Sha256, value: &[u8]) {
    hash.update((value.len() as u64).to_le_bytes());
    hash.update(value);
}

fn metadata(path: &Path) -> Result<Option<fs::Metadata>> {
    match path.symlink_metadata() {
        Ok(metadata) if !metadata.file_type().is_symlink() => Ok(Some(metadata)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        _ => Err(GitError::ConflictChanged),
    }
}

fn hash_file(hash: &mut Sha256, path: &Path) -> Result<()> {
    field(hash, path.as_os_str().as_encoded_bytes());
    let Some(metadata) = metadata(path)? else {
        hash.update([0]);
        return Ok(());
    };
    if !metadata.is_file() {
        return Err(GitError::ConflictChanged);
    }
    hash.update([1]);
    hash.update(metadata.len().to_le_bytes());
    let mut file = File::open(path).map_err(|_| GitError::ConflictChanged)?;
    let mut buffer = [0; 64 * 1024];
    loop {
        let n = file
            .read(&mut buffer)
            .map_err(|_| GitError::ConflictChanged)?;
        if n == 0 {
            break;
        }
        hash.update(&buffer[..n]);
    }
    Ok(())
}

fn original_tip(root: &Path, directory: &Path, hash: &mut Sha256) -> Result<()> {
    let path = directory.join("head-name");
    let Some(meta) = metadata(&path)? else {
        return Ok(());
    };
    if !meta.is_file() || meta.len() > 4096 {
        return Err(GitError::ConflictChanged);
    }
    let text = fs::read_to_string(path).map_err(|_| GitError::ConflictChanged)?;
    let reference = text.trim_end();
    if !reference.starts_with("refs/heads/") {
        return Ok(());
    }
    if !run(root, &["check-ref-format", reference])?
        .status
        .success()
    {
        return Err(GitError::ConflictChanged);
    }
    let value = run(
        root,
        &[
            "rev-parse",
            "--verify",
            "--quiet",
            "--end-of-options",
            reference,
        ],
    )?;
    match value.status.code() {
        Some(0) => field(hash, &value.stdout),
        Some(1) => field(hash, b"missing"),
        _ => return Err(GitError::ConflictChanged),
    }
    Ok(())
}

fn hash_operation(root: &Path, directory: &Path, hash: &mut Sha256) -> Result<()> {
    let Some(meta) = metadata(directory)? else {
        return Ok(());
    };
    if !meta.is_dir() || directory.canonicalize().ok().as_deref() != Some(directory) {
        return Err(GitError::ConflictChanged);
    }
    field(hash, directory.as_os_str().as_encoded_bytes());
    // These three private Git directories contain the active plan, including numbered
    // patches for the apply backend. No traversal of arbitrary repository paths.
    let mut files: Vec<_> = fs::read_dir(directory)
        .map_err(|_| GitError::ConflictChanged)?
        .map(|entry| {
            entry
                .map(|file| file.path())
                .map_err(|_| GitError::ConflictChanged)
        })
        .collect::<Result<_>>()?;
    files.sort();
    for path in files {
        if metadata(&path)?.is_some_and(|meta| meta.is_dir()) {
            continue;
        }
        hash_file(hash, &path)?;
    }
    original_tip(root, directory, hash)
}

pub(in crate::codex_gui::git::tool) fn fingerprint(root: &Path) -> Result<Sha256> {
    let mut hash = Sha256::new();
    field(
        &mut hash,
        changes::head(root).unwrap_or_default().as_bytes(),
    );
    let index = git_path(root, "index")?;
    let directory = index
        .parent()
        .ok_or(GitError::Directory)?
        .canonicalize()
        .map_err(|_| GitError::Directory)?;
    for name in [
        "HEAD",
        "index",
        "ORIG_HEAD",
        "MERGE_HEAD",
        "MERGE_MODE",
        "MERGE_MSG",
        "MERGE_AUTOSTASH",
        "CHERRY_PICK_HEAD",
        "REVERT_HEAD",
        "REBASE_HEAD",
        "AUTO_MERGE",
        "remoteai-update.json",
    ] {
        hash_file(&mut hash, &directory.join(name))?;
    }
    for name in DIRECTORIES {
        hash_operation(root, &directory.join(name), &mut hash)?;
    }
    Ok(hash)
}

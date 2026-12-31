//! Whole-file conflict resolution and reopening, including binary and modify/delete conflicts.
use super::{changes, commit_files, history, validate_path, GitError, Result};
use crate::codex_gui::git::{
    command, run,
    tool::{commit::IndexTransaction, file_actions, integration},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::{ErrorKind, Read, Write},
    path::Path,
    process::Stdio,
};

#[derive(Serialize)]
pub(crate) struct State {
    version: String,
    integration: Option<integration::Kind>,
    affected: Vec<String>,
    unresolved: Vec<String>,
    resolved: Vec<String>,
    selected: Option<Selection>,
}

#[derive(Serialize)]
struct Selection {
    path: String,
    ours: bool,
    theirs: bool,
    version: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Side {
    Ours,
    Theirs,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Control {
    Abort,
    Skip,
}

struct Blob {
    mode: String,
    id: String,
}

type Stages = [Option<Blob>; 3];

fn records(root: &Path, resolved: bool) -> Result<BTreeMap<String, Stages>> {
    let flag = if resolved {
        "--resolve-undo"
    } else {
        "--unmerged"
    };
    let (bytes, truncated) =
        history::bounded(root, &["ls-files", "-z", flag], 4 * history::HISTORY_BYTES)?;
    if truncated {
        return Err(GitError::TooManyFiles);
    }
    let text = std::str::from_utf8(&bytes).map_err(|_| GitError::File)?;
    let mut result = BTreeMap::<String, Stages>::new();
    for entry in text.split_terminator('\0') {
        let (metadata, path) = entry.split_once('\t').ok_or(GitError::File)?;
        validate_path(path)?;
        let fields: Vec<_> = metadata.split(' ').collect();
        let [mode, id, stage] = fields.as_slice() else {
            return Err(GitError::File);
        };
        commit_files::validate_commit(id)?;
        let slot = match *stage {
            "1" => 0,
            "2" => 1,
            "3" => 2,
            _ => return Err(GitError::File),
        };
        result.entry(path.to_owned()).or_default()[slot] = Some(Blob {
            mode: (*mode).to_owned(),
            id: (*id).to_owned(),
        });
    }
    Ok(result)
}

/// Content, not just size and mtime, binds both the selected side and the aggregate
/// abort/skip confirmation. Never follow a symlink while hashing a working copy.
fn content_digest(root: &Path, path: &str) -> Result<[u8; 32]> {
    file_actions::validate_file(root, path)?;
    let mut fingerprint = Sha256::new();
    let file = root.join(path);
    match fs::symlink_metadata(&file) {
        Ok(metadata) if metadata.is_file() && !metadata.file_type().is_symlink() => {
            fingerprint.update([1]);
            let mut reader = File::open(file).map_err(|_| GitError::File)?;
            let mut buf = [0; 64 * 1024];
            loop {
                let count = reader.read(&mut buf).map_err(|_| GitError::File)?;
                if count == 0 {
                    break;
                }
                fingerprint.update(&buf[..count]);
            }
        }
        Err(e) if e.kind() == ErrorKind::NotFound => fingerprint.update([0]),
        _ => return Err(GitError::ConflictUnsupported),
    }
    Ok(fingerprint.finalize().into())
}

fn selection(root: &Path, path: &str, stages: &Stages) -> Result<Selection> {
    if stages
        .iter()
        .flatten()
        .any(|blob| !matches!(blob.mode.as_str(), "100644" | "100755"))
    {
        return Err(GitError::ConflictUnsupported);
    }
    let mut fingerprint = integration::fingerprint(root)?;
    fingerprint.update(path);
    fingerprint.update(content_digest(root, path)?);
    Ok(Selection {
        path: path.to_owned(),
        ours: stages[1].is_some(),
        theirs: stages[2].is_some(),
        version: format!("{:x}", fingerprint.finalize()),
    })
}

pub(super) fn inspect(root: &Path, path: Option<&str>) -> Result<State> {
    let mut fingerprint = integration::fingerprint(root)?;
    let before = fingerprint.clone().finalize();
    let current = changes::read(root)?;
    let integration = current.integration.map(|status| status.kind);
    let unresolved = records(root, false)?;
    let mut resolved = if integration.is_some() {
        records(root, true)?
    } else {
        BTreeMap::new()
    };
    resolved.retain(|path, _| !unresolved.contains_key(path));
    let selected = path
        .map(|path| {
            let stages = unresolved
                .get(path)
                .or_else(|| resolved.get(path))
                .ok_or(GitError::ConflictChanged)?;
            selection(root, path, stages)
        })
        .transpose()?;
    let mut affected = Vec::new();
    for file in current.files.into_iter().filter(|file| file.status != "??") {
        fingerprint.update(&file.version);
        if !file.submodule && (file.conflict || !file.status.ends_with(' ')) {
            match content_digest(root, &file.path) {
                Ok(payload) => fingerprint.update(payload),
                // Unsupported modes cannot use whole-file resolution. Keep the operation
                // controls available and bind their metadata and original index entries.
                Err(GitError::ConflictUnsupported) => fingerprint.update([2]),
                Err(error) => return Err(error),
            }
        }
        affected.push(file.path);
    }
    if before != integration::fingerprint(root)?.finalize() {
        return Err(GitError::ConflictChanged);
    }
    Ok(State {
        version: format!("{:x}", fingerprint.finalize()),
        integration,
        affected,
        unresolved: unresolved.into_keys().collect(),
        resolved: resolved.into_keys().collect(),
        selected,
    })
}

pub(super) fn control(root: &Path, version: &str, mode: Control) -> Result<()> {
    let current = inspect(root, None)?;
    if current.version != version {
        return Err(GitError::ConflictChanged);
    }
    use integration::Kind;
    let args = match (current.integration, mode) {
        (Some(Kind::Merge), Control::Abort) => ["merge", "--abort"],
        (Some(Kind::Rebase), Control::Abort) => ["rebase", "--abort"],
        (Some(Kind::Rebase), Control::Skip) => ["rebase", "--skip"],
        (Some(Kind::CherryPick), Control::Abort) => ["cherry-pick", "--abort"],
        (Some(Kind::CherryPick), Control::Skip) => ["cherry-pick", "--skip"],
        (Some(Kind::Revert), Control::Abort) => ["revert", "--abort"],
        (Some(Kind::Revert), Control::Skip) => ["revert", "--skip"],
        _ => return Err(GitError::ConflictChanged),
    };
    let kind = current.integration.ok_or(GitError::ConflictChanged)?;
    integration::protect_recovery(root, kind, args[1])?;
    if inspect(root, None)?.version != version {
        return Err(GitError::ConflictChanged);
    }
    integration::finish_command(root, args)
}

fn check(status: std::io::Result<std::process::ExitStatus>) -> Result<()> {
    if status.map_err(|_| GitError::Unavailable)?.success() {
        Ok(())
    } else {
        Err(GitError::Operation)
    }
}

fn take(root: &Path, tx: &IndexTransaction, path: &str, blob: Option<&Blob>) -> Result<()> {
    if let Some(blob) = blob {
        let spec = format!("{},{},{}", blob.mode, blob.id, path);
        check(
            tx.command(root)
                .args(["update-index", "--add", "--cacheinfo", &spec])
                .status(),
        )?;
        // cacheinfo alone installs zeroed stat data. Refresh it against the freshly written
        // worktree file, or Git may refuse a subsequent merge --abort as "not up to date".
        check(
            tx.command(root)
                .args(["checkout-index", "--index", "--force", "--", path])
                .status(),
        )
    } else {
        check(
            tx.command(root)
                .args(["update-index", "--force-remove", "--", path])
                .status(),
        )?;
        remove_regular(&root.join(path))
    }
}

fn remove_regular(file: &Path) -> Result<()> {
    match fs::remove_file(file) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
        Err(_) => Err(GitError::Operation),
    }
}

/// Reinstall all original mode/oid pairs. Unlike checkout -m alone, this handles delete/modify.
fn revert_resolution(
    root: &Path,
    tx: &IndexTransaction,
    path: &str,
    stages: &Stages,
) -> Result<()> {
    if integration::read(root)?.is_none() {
        return Err(GitError::ConflictChanged);
    }
    // A subsequent edit or recreation belongs to the user, not to this resolution.
    let clean = command(root)
        .env("GIT_LITERAL_PATHSPECS", "1")
        .args([
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--quiet",
            "--",
            path,
        ])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|_| GitError::Operation)?;
    let tracked = run(root, &["--literal-pathspecs", "ls-files", "-z", "--", path])?;
    if !clean.success()
        || !tracked.status.success()
        || (tracked.stdout.is_empty() && root.join(path).exists())
    {
        return Err(GitError::Changed);
    }
    let first = stages
        .iter()
        .flatten()
        .next()
        .ok_or(GitError::ConflictChanged)?;
    let mut bytes = format!("0 {}\t{path}\0", "0".repeat(first.id.len()));
    for (index, stage) in stages.iter().enumerate() {
        if let Some(blob) = stage {
            bytes.push_str(&format!(
                "{} {} {}\t{path}\0",
                blob.mode,
                blob.id,
                index + 1
            ));
        }
    }
    let mut input = tempfile::NamedTempFile::new().map_err(|_| GitError::Operation)?;
    input
        .write_all(bytes.as_bytes())
        .map_err(|_| GitError::Operation)?;
    let data = input.reopen().map_err(|_| GitError::Operation)?;
    check(
        tx.command(root)
            .args(["update-index", "-z", "--index-info"])
            .stdin(data)
            .status(),
    )?;
    let args = match (&stages[1], &stages[2]) {
        (Some(_), Some(_)) => vec!["checkout", "--merge", "--", path],
        (Some(_), None) => vec!["checkout-index", "--stage=2", "--force", "--", path],
        (None, Some(_)) => vec!["checkout-index", "--stage=3", "--force", "--", path],
        _ => return Err(GitError::ConflictUnsupported),
    };
    check(tx.command(root).args(args).status())
}

fn backup(root: &Path, path: &str) -> Result<Option<tempfile::NamedTempFile>> {
    let target = root.join(path);
    if !target.exists() {
        return Ok(None);
    }
    let temp = tempfile::NamedTempFile::new_in(target.parent().ok_or(GitError::File)?)
        .map_err(|_| GitError::Operation)?;
    fs::copy(target, temp.path()).map_err(|_| GitError::Operation)?;
    Ok(Some(temp))
}

pub(super) fn update(root: &Path, path: &str, version: &str, side: Option<Side>) -> Result<()> {
    validate_path(path)?;
    let _claim = crate::codex_gui::project_editor::locks::acquire(&root.join(path), false)
        .map_err(|_| GitError::Locked)?;
    let tx = IndexTransaction::new(root)?;
    let records = records(root, side.is_none())?;
    let stages = records.get(path).ok_or(GitError::ConflictChanged)?;
    if selection(root, path, stages)?.version != version {
        return Err(GitError::ConflictChanged);
    }
    let saved = backup(root, path)?;
    // Backing up a large binary can take time. On a mismatch, return without installing
    // either the proposed side or our now stale backup over the new working file.
    tx.verify()?;
    if selection(root, path, stages)?.version != version {
        return Err(GitError::ConflictChanged);
    }
    let result = match side {
        Some(Side::Ours) => take(root, &tx, path, stages[1].as_ref()),
        Some(Side::Theirs) => take(root, &tx, path, stages[2].as_ref()),
        None => revert_resolution(root, &tx, path, stages),
    }
    .and_then(|()| tx.publish());
    if result.is_err() {
        if let Some(temp) = saved {
            temp.persist(root.join(path))
                .map_err(|_| GitError::Operation)?;
        } else {
            remove_regular(&root.join(path))?;
        }
    }
    result
}

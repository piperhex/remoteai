//! Rebase and sequencer controls can reset the worktree and then immediately replay
//! additional commits. Preflight both parts before running the first mutating command.
use super::super::{commit_files, GitError, Result};
use super::{changes, git_path, protect_paths, protect_tree, protection::names, Kind};
use std::{
    fs,
    io::{ErrorKind, Read},
    path::Path,
};

const STALE: GitError = GitError::ConflictChanged;
const MAX_PLAN: u64 = 16 * 1024 * 1024;
const COMMITS_PER_BATCH: usize = 128;

fn control_text(path: &Path) -> Result<Option<String>> {
    match path.symlink_metadata() {
        Ok(meta) if meta.is_file() && !meta.file_type().is_symlink() && meta.len() <= MAX_PLAN => {
            fs::read_to_string(path).map(Some).map_err(|_| STALE)
        }
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        _ => Err(STALE),
    }
}

fn abort_target(root: &Path, directory: &Path, kind: Kind) -> Result<String> {
    let original = match kind {
        Kind::Rebase => {
            let backend = if directory.join("rebase-merge").is_dir() {
                "rebase-merge"
            } else {
                "rebase-apply"
            };
            let state = directory.join(backend);
            match control_text(&state.join("orig-head"))? {
                Some(value) => Some(value),
                None => Some(control_text(&state.join("head"))?.ok_or(STALE)?),
            }
        }
        Kind::CherryPick | Kind::Revert => control_text(&directory.join("sequencer/head"))?,
        _ => None,
    };
    let target = original.or_else(|| changes::head(root)).ok_or(STALE)?;
    let id = target.trim();
    commit_files::validate_commit(id).map_err(|_| STALE)?;
    Ok(id.to_owned())
}

fn queue_ids(todo: &str, mut skip_first: bool) -> Result<Vec<String>> {
    let mut ids = Vec::new();
    for line in todo.lines() {
        let mut words = line.split_ascii_whitespace();
        let Some(action) = words.next() else {
            continue;
        };
        if !matches!(
            action,
            "pick"
                | "p"
                | "edit"
                | "e"
                | "reword"
                | "r"
                | "revert"
                | "squash"
                | "s"
                | "fixup"
                | "f"
                | "merge"
                | "m"
        ) {
            continue;
        }
        // Unlike rebase-merge, sequencer/todo includes the currently paused commit.
        if skip_first {
            skip_first = false;
            continue;
        }
        let first = words.next().ok_or(STALE)?;
        let id = if matches!(first, "-c" | "-C") {
            words.next().ok_or(STALE)?
        } else if matches!(action, "merge" | "m") {
            continue;
        } else {
            first
        };
        if !(4..=64).contains(&id.len()) || !id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err(STALE);
        }
        ids.push(id.to_owned());
    }
    Ok(ids)
}

fn pending_patches(directory: &Path) -> Result<Vec<String>> {
    let current = control_text(&directory.join("next"))?.ok_or(STALE)?;
    let current: u32 = current.trim().parse().map_err(|_| STALE)?;
    let mut ids = Vec::new();
    for item in fs::read_dir(directory).map_err(|_| STALE)? {
        let item = item.map_err(|_| STALE)?;
        let Some(number) = item
            .file_name()
            .to_str()
            .and_then(|s| s.parse::<u32>().ok())
        else {
            continue;
        };
        if number <= current {
            continue;
        }
        if !item.file_type().is_ok_and(|kind| kind.is_file()) {
            return Err(STALE);
        }
        let mut header = [0u8; 70];
        let count = fs::File::open(item.path())
            .and_then(|mut f| f.read(&mut header))
            .map_err(|_| STALE)?;
        let fields = std::str::from_utf8(&header[..count]).map_err(|_| STALE)?;
        let id = fields
            .strip_prefix("From ")
            .and_then(|s| s.split_ascii_whitespace().next())
            .ok_or(STALE)?;
        commit_files::validate_commit(id).map_err(|_| STALE)?;
        ids.push(id.to_owned());
    }
    Ok(ids)
}

fn pending(root: &Path, directory: &Path, kind: Kind) -> Result<()> {
    let commits = match kind {
        Kind::Rebase if directory.join("rebase-apply").is_dir() => {
            pending_patches(&directory.join("rebase-apply"))?
        }
        Kind::Rebase => {
            let plan = control_text(&directory.join("rebase-merge/git-rebase-todo"))?;
            queue_ids(plan.as_deref().unwrap_or_default(), false)?
        }
        Kind::CherryPick | Kind::Revert => {
            let plan = control_text(&directory.join("sequencer/todo"))?;
            queue_ids(plan.as_deref().unwrap_or_default(), true)?
        }
        _ => return Ok(()),
    };
    // Only commits and their changed paths go to Git. No subjects, messages or editor
    // instructions from the queue are passed through, and no ignored trees are scanned.
    for batch in commits.chunks(COMMITS_PER_BATCH) {
        let filter = if matches!(kind, Kind::Revert) {
            "--diff-filter=DMT"
        } else {
            "--diff-filter=AMT"
        };
        let mut args = vec![
            "log",
            "--no-walk=unsorted",
            "--no-show-signature",
            "--format=",
            "--name-only",
            "--no-renames",
            "--no-ext-diff",
            "--no-textconv",
            "-z",
            "-m",
            "--root",
            filter,
        ];
        args.extend(batch.iter().map(String::as_str));
        args.push("--");
        let paths = names(root, &args)?
            .split_terminator('\0')
            .map(str::to_owned)
            .collect::<Vec<_>>();
        protect_paths(root, &paths)?;
    }
    Ok(())
}

pub(in crate::codex_gui::git::tool) fn protect(
    root: &Path,
    kind: Kind,
    action: &str,
) -> Result<()> {
    let index = git_path(root, "index")?;
    let directory = index.parent().ok_or(GitError::Directory)?;
    if action == "--abort" {
        return protect_tree(root, &abort_target(root, directory, kind)?);
    }
    if action == "--skip" {
        protect_tree(root, &changes::head(root).ok_or(STALE)?)?;
    }
    pending(root, directory, kind)
}

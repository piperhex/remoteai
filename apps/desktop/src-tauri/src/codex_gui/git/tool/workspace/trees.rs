//! A linked checkout is addressed only through Git's own worktree registry.
use super::{
    changes, commit_files, ensure_idle, output, revision, run_change, validate_branch,
    validate_name, Response, Result, LINK_ERROR, STALE, WRITE_ERROR,
};
use crate::codex_gui::platform::execution_path;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
};

#[derive(Deserialize, Copy, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Operation {
    Lock,
    Unlock,
    Move,
    Remove,
}

#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Entry {
    path: String,
    head: String,
    branch: Option<String>,
    current: bool,
    primary: bool,
    locked: bool,
    prunable: bool,
    dirty: Option<bool>,
    removable: bool,
}

pub(in crate::codex_gui::git) fn entries(root: &Path) -> Result<Vec<Entry>> {
    let text = output(root, &["worktree", "list", "--porcelain", "-z"])?;
    let mut list = Vec::new();
    for (i, block) in text.split("\0\0").filter(|b| !b.is_empty()).enumerate() {
        let mut lines = block.split('\0');
        let path = lines
            .next()
            .and_then(|s| s.strip_prefix("worktree "))
            .ok_or(LINK_ERROR)?;
        let mut row = Entry {
            path: path.to_owned(),
            primary: i == 0,
            ..Entry::default()
        };
        let mut bare = false;
        for line in lines {
            let (name, value) = line.split_once(' ').unwrap_or((line, ""));
            match name {
                "HEAD" => row.head = value.to_owned(),
                "branch" => row.branch = value.strip_prefix("refs/heads/").map(str::to_owned),
                "locked" => row.locked = true,
                "prunable" => row.prunable = true,
                "bare" => bare = true,
                _ => {}
            }
        }
        if bare {
            continue;
        }
        if let Ok(path) = Path::new(path).canonicalize() {
            row.current = path == root;
            row.path = execution_path(&path);
        }
        list.push(row);
    }
    Ok(list)
}

pub(super) fn resolve(list: &[Entry], path: &str) -> Result<PathBuf> {
    let entry = list
        .iter()
        .find(|e| e.path == path && !e.prunable)
        .ok_or(STALE)?;
    let location = Path::new(path).canonicalize().map_err(|_| STALE)?;
    if execution_path(&location) != path || !location.join(".git").exists() {
        return Err(LINK_ERROR);
    }
    let root = super::super::super::repository(&location)?;
    if root != location || changes::head(&root).as_deref() != Some(&entry.head) {
        return Err(STALE);
    }
    let current = list.iter().find(|e| e.current).ok_or(STALE)?;
    if common(&location)? != common(Path::new(&current.path))? {
        return Err(LINK_ERROR);
    }
    Ok(location)
}

fn common(path: &Path) -> Result<PathBuf> {
    let name = output(
        path,
        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
    )?;
    Path::new(&name).canonicalize().map_err(|_| LINK_ERROR)
}

pub(super) fn list(root: &Path) -> Result<Response> {
    let mut trees = entries(root)?;
    // The registry itself is cheap. Bound expensive worktree scans on projects with many agents.
    for tree in trees.iter_mut().filter(|tree| !tree.prunable).take(64) {
        let location = Path::new(&tree.path);
        tree.dirty = output(
            location,
            &["status", "--porcelain", "--untracked-files=normal"],
        )
        .ok()
        .map(|s| !s.is_empty());
        tree.removable = !tree.current
            && !tree.primary
            && !tree.locked
            && tree.dirty == Some(false)
            && removable(location).is_ok();
    }
    Ok(Response::Trees { trees })
}

fn removable(path: &Path) -> Result<()> {
    ensure_idle(path)?;
    super::validate_index(path)?;
    let status = output(
        path,
        &[
            "status",
            "--porcelain",
            "--untracked-files=normal",
            "--ignored",
            "--ignore-submodules=none",
        ],
    )?;
    if !status.is_empty() {
        return Err(super::GitError::Workspace("client.gitExtras.dirtyTree"));
    }
    Ok(())
}

pub(super) fn target(list: &[Entry], name: &str) -> Result<PathBuf> {
    validate_name(name)?;
    if name.starts_with('.')
        || name.ends_with(['.', ' '])
        || !name
            .chars()
            .all(|ch| ch.is_alphanumeric() || matches!(ch, '-' | '_' | '.'))
    {
        return Err(LINK_ERROR);
    }
    let main = list
        .iter()
        .find(|t| t.primary && !t.prunable)
        .ok_or(STALE)?;
    let main = Path::new(&main.path)
        .canonicalize()
        .map_err(|_| LINK_ERROR)?;
    let prefix = main
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or(LINK_ERROR)?;
    let base = main
        .parent()
        .ok_or(LINK_ERROR)?
        .join(format!("{prefix}.worktrees"));
    Ok(base.join(name))
}

fn destination(list: &[Entry], name: &str) -> Result<PathBuf> {
    let path = target(list, name)?;
    let base = path.parent().ok_or(LINK_ERROR)?;
    if !base.exists() {
        fs::create_dir(base).map_err(|_| WRITE_ERROR)?;
    }
    if !base.symlink_metadata().is_ok_and(|meta| meta.is_dir())
        || base.canonicalize().map_err(|_| LINK_ERROR)? != base
    {
        return Err(LINK_ERROR);
    }
    if path.symlink_metadata().is_ok() || list.iter().any(|t| t.path == execution_path(&path)) {
        return Err(super::GitError::Workspace("client.gitExtras.targetExists"));
    }
    Ok(path)
}

pub(super) fn create(root: &Path, branch: &str, base: &str, existing: bool) -> Result<Response> {
    validate_branch(root, branch)?;
    revision::validate_commit(root, base)?;
    let folder = branch.replace('/', "-");
    let path = execution_path(&destination(&entries(root)?, &folder)?);
    if existing {
        let reference = format!("refs/heads/{branch}");
        if output(root, &["rev-parse", "--verify", &reference])? != base {
            return Err(STALE);
        }
        run_change(
            root,
            &["worktree", "add", "--no-guess-remote", "--", &path, branch],
        )
    } else {
        run_change(root, &["worktree", "add", "-b", branch, "--", &path, base])
    }
}

pub(super) fn manage(
    root: &Path,
    path: &str,
    head: &str,
    op: Operation,
    name: Option<String>,
) -> Result<Response> {
    let list = entries(root)?;
    let entry = list
        .iter()
        .find(|item| {
            item.path == path
                && !item.current
                && !item.primary
                && !item.prunable
                && item.head == head
        })
        .ok_or(STALE)?;
    commit_files::validate_commit(head)?;
    let location = resolve(&list, path)?;
    match op {
        Operation::Lock if !entry.locked => run_change(root, &["worktree", "lock", "--", path]),
        Operation::Unlock if entry.locked => run_change(root, &["worktree", "unlock", "--", path]),
        Operation::Move if !entry.locked => {
            ensure_idle(&location)?;
            let target = destination(&list, name.as_deref().ok_or(LINK_ERROR)?)?;
            run_change(
                root,
                &["worktree", "move", "--", path, &execution_path(&target)],
            )
        }
        Operation::Remove if !entry.locked => {
            removable(&location)?;
            run_change(root, &["worktree", "remove", "--", path])
        }
        _ => Err(STALE),
    }
}

pub(super) fn prune(root: &Path, mut paths: Vec<String>) -> Result<Response> {
    let mut stale: Vec<_> = entries(root)?
        .into_iter()
        .filter(|e| e.prunable && !e.locked)
        .map(|e| e.path)
        .collect();
    stale.sort();
    paths.sort();
    if paths.is_empty() || paths != stale || paths.iter().any(|p| Path::new(p).exists()) {
        return Err(STALE);
    }
    run_change(root, &["worktree", "prune", "--expire=now"])
}

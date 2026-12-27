//! Attached repositories are opt-in, project-local and never represented by a parent gitlink.
use super::super::{repositories, validate_path};
use super::{apply, run, GitError, Response, Result};
use std::{collections::BTreeSet, fs, path::Path};

const KEY: &str = "remoteai.mappedRepository";
const INVALID: &str = "client.gitSync.invalidMapping";
const MAX_SCAN: usize = 4000;
const MAX_DEPTH: usize = 4;
const MAX_MAPPINGS: usize = 64;

fn validate(path: &str) -> Result<()> {
    validate_path(path)?;
    if path.len() > 1024 || path.chars().any(char::is_control) {
        return Err(GitError::Sync(INVALID));
    }
    Ok(())
}

pub(in crate::codex_gui::git::tool) fn configured(root: &Path) -> Result<Vec<String>> {
    let result = run(
        root,
        &["config", "--local", "--no-includes", "-z", "--get-all", KEY],
    )?;
    if result.status.code() == Some(1) {
        return Ok(vec![]);
    }
    if !result.status.success() {
        return Err(GitError::Operation);
    }
    let text = String::from_utf8(result.stdout).map_err(|_| GitError::File)?;
    let paths: BTreeSet<_> = text
        .split_terminator('\0')
        .filter(|path| validate(path).is_ok())
        .map(String::from)
        .collect();
    if paths.len() > MAX_MAPPINGS {
        return Err(GitError::TooManyFiles);
    }
    Ok(paths.into_iter().collect())
}

fn can_attach(root: &Path, path: &str) -> Result<bool> {
    validate(path)?;
    let dir = root.join(path);
    if dir.canonicalize().ok().as_deref() != Some(&dir) || !repositories::initialized(root, path) {
        return Ok(false);
    }
    let nested = dir
        .ancestors()
        .skip(1)
        .take_while(|parent| *parent != root)
        .any(|parent| parent.join(".git").exists());
    if nested {
        return Ok(false);
    }
    let status = run(
        root,
        &[
            "--literal-pathspecs",
            "ls-files",
            "--stage",
            "-z",
            "--",
            path,
        ],
    )?;
    Ok(status.status.success() && status.stdout.is_empty())
}

pub(super) fn change(root: &Path, path: &str, include: bool) -> Result<()> {
    validate(path)?;
    let mappings = configured(root)?;
    if include {
        if mappings.len() >= MAX_MAPPINGS
            || mappings.iter().any(|value| value == path)
            || !can_attach(root, path)?
        {
            return Err(GitError::Sync(INVALID));
        }
        apply(root, &["config", "--local", "--add", KEY, path], INVALID)
    } else {
        if !mappings.iter().any(|value| value == path) {
            return Err(GitError::Changed);
        }
        apply(
            root,
            &[
                "config",
                "--local",
                "--fixed-value",
                "--unset-all",
                KEY,
                path,
            ],
            INVALID,
        )
    }
}

fn skip(name: &str) -> bool {
    matches!(
        name,
        ".git"
            | "node_modules"
            | "target"
            | "dist"
            | "build"
            | "vendor"
            | ".codex-tmp"
            | ".worktrees"
            | ".artifacts"
            | ".cache"
            | ".venv"
            | ".gradle"
    )
}

/// Only scan on an explicit request. Do not follow symlinks, reparse points or nested repositories.
pub(super) fn scan(root: &Path) -> Result<Response> {
    let known = configured(root)?;
    let mut paths = vec![];
    let mut pending = vec![(root.to_path_buf(), 0)];
    let mut count = 0;
    let mut limited = false;
    'outer: while let Some((parent, depth)) = pending.pop() {
        let Ok(children) = fs::read_dir(&parent) else {
            continue;
        };
        for child in children.flatten() {
            if !child.file_type().is_ok_and(|kind| kind.is_dir())
                || skip(&child.file_name().to_string_lossy())
            {
                continue;
            }
            count += 1;
            if count > MAX_SCAN || paths.len() >= MAX_MAPPINGS {
                limited = true;
                break 'outer;
            }
            let dir = child.path();
            if dir.canonicalize().ok().as_deref() != Some(&dir) {
                continue;
            }
            if dir.join(".git").exists() {
                let Some(relative) = dir.strip_prefix(root).ok().and_then(Path::to_str) else {
                    continue;
                };
                let path = relative.replace('\\', "/");
                if !known.contains(&path) && can_attach(root, &path)? {
                    paths.push(path);
                }
            } else if depth + 1 < MAX_DEPTH {
                pending.push((dir, depth + 1));
            }
        }
    }
    paths.sort();
    Ok(Response::Candidates { paths, limited })
}

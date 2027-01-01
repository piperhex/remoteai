//! An index restore on a dirty checkout must never merge or reset unrelated staged entries.
//! On the original base only, apply the exact WIP patch and copy selected index entries separately.
use super::super::{
    changes, check_head, commit::IndexTransaction, commit_files, file_actions, history,
    integration, patch, validate_path, GitError, Response, Result, LARGE, STALE, WRITE_ERROR,
};
use super::{content, output, sections};
use std::{collections::BTreeSet, path::Path};

const LOCAL: GitError = GitError::Workspace("client.gitExtras.keepLocal");

fn names(root: &Path, from: &str, to: Option<&str>) -> Result<BTreeSet<String>> {
    let mut args = vec![
        "diff",
        "--no-renames",
        "--no-ext-diff",
        "--no-textconv",
        "--name-status",
        "-z",
    ];
    if to.is_none() {
        args.push("--cached");
    }
    args.push(from);
    args.extend(to);
    args.push("--");
    let (data, too_large) = history::bounded(root, &args, patch::LIMIT)?;
    if too_large {
        return Err(LARGE);
    }
    Ok(commit_files::parse(&data)?
        .into_iter()
        .map(|file| file.path)
        .collect())
}

/// Git's normal stash merge may overwrite ignored files on a seemingly clean checkout.
/// Check only the changes from the stash's own base and its optional untracked tree.
pub(in crate::codex_gui::git::tool) fn protect_apply(
    root: &Path,
    id: &str,
    restore_index: bool,
) -> Result<()> {
    let base = format!("{id}^1");
    let mut targets = names(root, &base, Some(id))?;
    if restore_index {
        targets.extend(names(root, &base, Some(&format!("{id}^2")))?);
    }
    let parents = output(root, &["rev-list", "--parents", "--max-count=1", id])?;
    if let Some(extra) = parents.split_whitespace().nth(3) {
        commit_files::validate_commit(extra)?;
        let (bytes, truncated) = history::bounded(
            root,
            &["ls-tree", "-r", "--name-only", "-z", extra],
            patch::LIMIT,
        )?;
        if truncated {
            return Err(LARGE);
        }
        for path in patch::text(bytes)?.split_terminator('\0') {
            validate_path(path)?;
            targets.insert(path.to_owned());
        }
    }
    file_actions::validate_scope(&changes::read(root)?.files, &targets).map_err(|_| LOCAL)?;
    integration::protect_paths(root, &targets.into_iter().collect::<Vec<_>>())
}

fn retained(root: &Path, index: &str, targets: &BTreeSet<String>) -> Result<BTreeSet<String>> {
    let differences = names(root, index, None)?;
    let mut kept = BTreeSet::new();
    let state = changes::read(root)?;
    file_actions::validate_scope(&state.files, targets).map_err(|_| LOCAL)?;
    for file in state.files {
        for path in std::iter::once(file.path).chain(file.original_path) {
            if !targets.contains(&path) {
                continue;
            }
            // Keep-index can leave exactly the stash's staged version checked out.
            if !file.status.ends_with(' ') || differences.contains(&path) {
                return Err(LOCAL);
            }
            kept.insert(path);
        }
    }
    Ok(kept)
}

fn remaining(root: &Path, id: &str, data: &str, kept: &BTreeSet<String>) -> Result<String> {
    if kept.is_empty() {
        return Ok(data.to_owned());
    }
    let mut blocks = if data.is_empty() {
        String::new()
    } else {
        sections(root, data)?
            .into_iter()
            .filter(|(path, _)| !kept.contains(path))
            .map(|(_, patch)| patch)
            .collect::<String>()
    };
    let index = format!("{id}^2");
    let mut args = vec![
        "diff",
        "--full-index",
        "--no-renames",
        "--no-ext-diff",
        "--no-textconv",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        "--binary",
        "--no-color",
        &index,
        id,
        "--",
    ];
    args.extend(kept.iter().map(String::as_str));
    let (bytes, large) = history::bounded(root, &args, patch::LIMIT)?;
    if large || blocks.len() + bytes.len() > patch::LIMIT as usize {
        return Err(LARGE);
    }
    blocks.push_str(&patch::text(bytes)?);
    Ok(blocks)
}

fn copy_staged(root: &Path, tx: &IndexTransaction, index: &str, selected: &[String]) -> Result<()> {
    for path in selected {
        file_actions::validate_file(root, path)?;
    }
    let result = tx
        .command(root)
        .args([
            "restore",
            "--staged",
            "--source",
            index,
            "--pathspec-file-nul",
            "--pathspec-from-file",
        ])
        .arg(tx.pathspec(selected)?)
        .status()
        .map_err(|_| WRITE_ERROR)?;
    if !result.success() {
        return Err(WRITE_ERROR);
    }
    Ok(())
}

pub(super) fn original_base(
    root: &Path,
    id: &str,
    head: &str,
    restore_index: bool,
) -> Result<Option<Response>> {
    if output(root, &["rev-parse", "--verify", &format!("{id}^1")])? != head
        || changes::read(root)?.files.is_empty()
    {
        return Ok(None);
    }
    let tx = IndexTransaction::new(root)?;
    check_head(root, head)?;
    let index = format!("{id}^2");
    let (data, _) = content(root, id)?;
    let staged = names(root, &index, Some("HEAD"))?;
    let mut targets = staged.clone();
    if !data.is_empty() {
        targets.extend(patch::paths(root, &data)?);
    }
    let kept = retained(root, &index, &targets)?;
    let delta = remaining(root, id, &data, &kept)?;
    let add: Vec<_> = staged.difference(&kept).cloned().collect();
    if restore_index && !add.is_empty() {
        copy_staged(root, &tx, &index, &add)?;
    }
    let affected = if delta.is_empty() {
        Vec::new()
    } else {
        let paths = patch::paths(root, &delta)?;
        if paths.iter().any(|path| !targets.contains(path)) {
            return Err(STALE);
        }
        patch::run(root, &delta, true)?;
        paths
    };
    check_head(root, head)?;
    if kept != retained(root, &index, &targets)? {
        return Err(STALE);
    }
    tx.verify()?;
    if !delta.is_empty() {
        integration::protect_paths(root, &affected)?;
        patch::run(root, &delta, false)?;
    }
    if restore_index && !add.is_empty() {
        tx.publish()?;
    }
    Ok(Some(Response::Done))
}

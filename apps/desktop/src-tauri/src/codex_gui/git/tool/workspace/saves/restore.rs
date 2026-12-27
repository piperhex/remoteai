//! An index restore on a dirty checkout must never merge or reset unrelated staged entries.
//! On the original base only, apply the exact WIP patch and copy selected index entries separately.
use super::super::{
    changes, check_head, commit::IndexTransaction, commit_files, file_actions, history, patch,
    GitError, Response, Result, LARGE, STALE, WRITE_ERROR,
};
use super::{content, output, sections};
use std::{collections::BTreeSet, path::Path};

const LOCAL: GitError = GitError::Workspace("client.gitExtras.keepLocal");

fn names(root: &Path, from: &str, cached: bool) -> Result<BTreeSet<String>> {
    let mut args = vec![
        "diff",
        "--no-renames",
        "--no-ext-diff",
        "--no-textconv",
        "--name-status",
        "-z",
    ];
    if cached {
        args.push("--cached");
    }
    args.push(from);
    if !cached {
        args.push("HEAD");
    }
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

fn retained(root: &Path, index: &str, targets: &BTreeSet<String>) -> Result<BTreeSet<String>> {
    let differences = names(root, index, true)?;
    let mut kept = BTreeSet::new();
    for file in changes::read(root)?.files {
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
    let data = content(root, id)?;
    let staged = names(root, &index, false)?;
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
    if !delta.is_empty() {
        if patch::paths(root, &delta)?
            .iter()
            .any(|path| !targets.contains(path))
        {
            return Err(STALE);
        }
        patch::run(root, &delta, true)?;
    }
    check_head(root, head)?;
    if kept != retained(root, &index, &targets)? {
        return Err(STALE);
    }
    tx.verify()?;
    if !delta.is_empty() {
        patch::run(root, &delta, false)?;
    }
    if restore_index && !add.is_empty() {
        tx.publish()?;
    }
    Ok(Some(Response::Done))
}

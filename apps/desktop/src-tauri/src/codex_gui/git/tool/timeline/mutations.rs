//! History-changing actions require a pinned clean branch and never publish a rewritten ref.
use super::{changes, history, query, GitError, Result};
use crate::codex_gui::git::{
    command_options, output,
    tool::{actions, commit, integration},
    validate_branch,
};
use serde::Deserialize;
use std::{io::Write, path::Path, process::Stdio};

const INVALID_PLAN: &str = "client.gitTimeline.invalidPlan";
const NOT_LINEAR: &str = "client.gitTimeline.notLinear";
const MAX_MESSAGE_BYTES: usize = 16 * 1024;

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Mode {
    CherryPick,
    Revert,
    Undo,
    Reword,
    Rebase,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Operation {
    Pick,
    Squash,
    Fixup,
    Drop,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Step {
    commit: String,
    operation: Operation,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Edit {
    head: String,
    branch: String,
    commit: String,
    mode: Mode,
    mainline: Option<usize>,
    message: Option<String>,
    steps: Option<Vec<Step>>,
}

fn preflight(root: &Path, edit: &Edit) -> Result<()> {
    if (edit.mode == Mode::Reword) != edit.message.is_some()
        || (edit.mode == Mode::Rebase) != edit.steps.is_some()
        || (edit.mainline.is_some() && !matches!(edit.mode, Mode::CherryPick | Mode::Revert))
    {
        return Err(GitError::Selection);
    }
    validate_branch(root, &edit.branch)?;
    commit::require_idle(root)?;
    let state = changes::read(root)?;
    // Do not reconstruct a write target from Git's potentially ambiguous short spelling.
    if state.head.as_deref() != Some(&edit.head)
        || state.branch.as_deref() != Some(&edit.branch)
        || output(root, &["symbolic-ref", "--quiet", "HEAD"])?
            != format!("refs/heads/{}", edit.branch)
    {
        return Err(GitError::RevisionChanged);
    }
    if state.integration.is_some() {
        return Err(GitError::Conflict);
    }
    if !state.files.is_empty() {
        return Err(GitError::Timeline("client.gitTimeline.cleanRequired"));
    }
    Ok(())
}

fn unpublished(root: &Path, commit: &str) -> Result<()> {
    let reference = output(
        root,
        &[
            "for-each-ref",
            "--count=1",
            "--format=%(refname)",
            "--contains",
            commit,
            "refs/remotes/",
            "refs/tags/",
        ],
    )?;
    if !reference.is_empty() {
        return Err(GitError::Timeline("client.gitTimeline.published"));
    }
    Ok(())
}

/// Only a complete linear suffix is eligible. An arbitrary hash cannot be introduced by a replay plan.
pub(super) fn plan(root: &Path, commit: &str) -> Result<Vec<history::Commit>> {
    let initial = query::one(root, commit)?;
    let tip = changes::head(root).ok_or(GitError::Changed)?;
    let range = initial
        .parents
        .first()
        .map(|base| format!("{base}..{tip}"))
        .unwrap_or(tip);
    let limit = format!("--max-count={}", history::PAGE_SIZE + 1);
    let page = query::page(
        root,
        &[
            "log",
            "--no-show-signature",
            "--first-parent",
            "-z",
            query::FORMAT,
            &limit,
            &range,
            "--",
        ],
    )?;
    if page.has_more
        || page.commits.last().is_none_or(|row| row.hash != commit)
        || page.commits.iter().any(|row| row.parents.len() > 1)
    {
        return Err(GitError::Timeline(NOT_LINEAR));
    }
    if initial.parents.is_empty()
        && output(root, &["rev-parse", "--is-shallow-repository"])? == "true"
    {
        return Err(GitError::Timeline(NOT_LINEAR));
    }
    unpublished(root, commit)?;
    Ok(page.commits.into_iter().rev().collect())
}

fn safety_copy(root: &Path, head: &str) -> Result<String> {
    let reference = format!("refs/remoteai/history/{}", uuid::Uuid::new_v4());
    if !actions::run(root, &["update-ref", &reference, head, ""])? {
        return Err(GitError::Operation);
    }
    Ok(head.to_owned())
}

fn check_result(root: &Path, ok: bool) -> Result<()> {
    if integration::read_git(root)?.is_some() {
        return Err(GitError::Integrate);
    }
    if !ok {
        return Err(GitError::Timeline("client.gitTimeline.actionFailed"));
    }
    Ok(())
}

fn import_commit(root: &Path, edit: &Edit) -> Result<()> {
    let row = query::one(root, &edit.commit)?;
    let operation = if edit.mode == Mode::CherryPick {
        "cherry-pick"
    } else {
        "revert"
    };
    let mut args = vec![operation, "--no-edit"];
    let parent;
    if row.parents.len() > 1 {
        parent = edit
            .mainline
            .filter(|i| (1..=row.parents.len()).contains(i))
            .ok_or(GitError::Selection)?
            .to_string();
        args.extend(["--mainline", &parent]);
    } else if edit.mainline.is_some() {
        return Err(GitError::Selection);
    }
    args.push(&edit.commit);
    check_result(root, actions::run(root, &args)?)
}

fn undo(root: &Path, edit: &Edit) -> Result<String> {
    if edit.head != edit.commit {
        return Err(GitError::RevisionChanged);
    }
    let row = query::one(root, &edit.commit)?;
    unpublished(root, &edit.commit)?;
    let backup = safety_copy(root, &edit.head)?;
    // A compare-and-swap on the original branch leaves the index and worktree untouched.
    let branch = format!("refs/heads/{}", edit.branch);
    let args = match row.parents.first() {
        Some(parent) => vec!["update-ref", &branch, parent, &edit.head],
        None if output(root, &["rev-parse", "--is-shallow-repository"])? == "false" => {
            vec!["update-ref", "-d", &branch, &edit.head]
        }
        None => return Err(GitError::Timeline(NOT_LINEAR)),
    };
    check_result(root, actions::run(root, &args)?)?;
    Ok(backup)
}

fn sequence(rows: &[history::Commit], steps: &[Step]) -> Result<String> {
    let invalid = || GitError::Timeline(INVALID_PLAN);
    let mut remaining: std::collections::HashSet<_> =
        rows.iter().map(|row| row.hash.as_str()).collect();
    if remaining.len() != steps.len() {
        return Err(invalid());
    }
    let mut result = String::new();
    let mut picked = false;
    for step in steps {
        if !remaining.remove(step.commit.as_str()) {
            return Err(invalid());
        }
        let operation = match step.operation {
            Operation::Pick => {
                picked = true;
                "pick"
            }
            Operation::Squash if picked => "squash",
            Operation::Fixup if picked => "fixup",
            Operation::Drop => "drop",
            _ => return Err(invalid()),
        };
        result.push_str(&format!("{operation} {}\n", step.commit));
    }
    if !picked {
        return Err(invalid());
    }
    Ok(result)
}

fn reword(rows: &[history::Commit], message: &str) -> Result<String> {
    if message.trim().is_empty() || message.contains('\0') || message.len() > MAX_MESSAGE_BYTES {
        return Err(GitError::Selection);
    }
    let mut result = String::new();
    for (index, row) in rows.iter().enumerate() {
        // Reword is first, before any point at which a conflict could interrupt the sequence.
        let operation = if index == 0 { "reword" } else { "pick" };
        result.push_str(&format!("{operation} {}\n", row.hash));
    }
    Ok(result)
}

fn editor_file(contents: &str) -> Result<tempfile::NamedTempFile> {
    let mut file = tempfile::NamedTempFile::new().map_err(|_| GitError::Operation)?;
    file.write_all(contents.as_bytes())
        .map_err(|_| GitError::Operation)?;
    file.flush().map_err(|_| GitError::Operation)?;
    Ok(file)
}

/// Git invokes its editors via its bundled shell. These are constant programs, with only private
/// temporary file paths in the environment. Neither the message nor any ref is interpolated.
fn replay(root: &Path, edit: &Edit) -> Result<String> {
    let rows = plan(root, &edit.commit)?;
    let initial = rows.first().ok_or(GitError::Selection)?;
    let message = edit.message.as_deref().unwrap_or_default();
    let text = if edit.mode == Mode::Reword {
        reword(&rows, message)?
    } else {
        sequence(&rows, edit.steps.as_deref().ok_or(GitError::Selection)?)?
    };
    let todo = editor_file(&text)?;
    let document = editor_file(message)?;
    let mut git = command_options(root, false);
    if edit.mode == Mode::Reword {
        git.args(["-c", "commit.cleanup=verbatim"]);
    }
    git.args([
        "-c",
        "rebase.autoSquash=false",
        "-c",
        "rebase.updateRefs=false",
        "-c",
        "rebase.rebaseMerges=false",
        "-c",
        "rebase.autoStash=false",
        "rebase",
        "--interactive",
        "--keep-empty",
        "--empty=keep",
    ])
    .arg(
        initial
            .parents
            .first()
            .map(String::as_str)
            .unwrap_or("--root"),
    )
    .env("REMOTEAI_SEQUENCE", todo.path())
    .env(
        "GIT_SEQUENCE_EDITOR",
        r#"f() { cat "$REMOTEAI_SEQUENCE" > "$1"; }; f"#,
    )
    .env("GIT_EDITOR", "true");
    if edit.mode == Mode::Reword {
        git.env("REMOTEAI_MESSAGE", document.path()).env(
            "GIT_EDITOR",
            r#"f() { cat "$REMOTEAI_MESSAGE" > "$1"; }; f"#,
        );
    }
    preflight(root, edit)?;
    let backup = safety_copy(root, &edit.head)?;
    let status = git
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|_| GitError::Unavailable)?;
    check_result(root, status.success())?;
    Ok(backup)
}

pub(super) fn execute(root: &Path, edit: Edit) -> Result<Option<String>> {
    preflight(root, &edit)?;
    match edit.mode {
        Mode::CherryPick | Mode::Revert => import_commit(root, &edit).map(|()| None),
        Mode::Undo => undo(root, &edit).map(Some),
        Mode::Reword | Mode::Rebase => replay(root, &edit).map(Some),
    }
}

//! Safe Merge/Rebase updates, with explicit stashing when native autostash cannot preserve the index/untracked files.
use super::super::{command_options, run};
use super::actions::{self, Action, ActionRequest, Strategy};
use super::update_backup::{self, Phase};
use super::{changes, file_actions, integration, workspace, GitError, Result};
use std::{path::Path, process::Stdio};

pub(super) fn preflight(root: &Path) -> Result<changes::Changes> {
    if update_backup::read(root)?.is_some() {
        return Err(GitError::UpdatePending);
    }
    let state = changes::read(root)?;
    if state.files.iter().any(|file| file.conflict) {
        return Err(GitError::Conflict);
    }
    // Stashes cannot preserve changed gitlinks. A child-first update can still be a pure
    // fast-forward, but only the fetched parent commit can establish that.
    let has_link_change = state.files.iter().any(|file| {
        file.submodule && (file.reference_changed == Some(true) || !file.status.starts_with(' '))
    });
    if has_link_change && !state.files.iter().all(advanced_child) {
        return Err(GitError::UpdateSubmodule);
    }
    Ok(state)
}

fn advanced_child(file: &changes::Change) -> bool {
    file.submodule && file.status == " M" && file.reference_changed == Some(true)
}

/// A parent diff can flag a changed gitlink even when the child already matches the target.
/// Check the actual tree entry and the child's own worktree independently.
fn child_matches(root: &Path, target: &str, path: &str) -> Result<bool> {
    let child = root.join(path);
    let Some(head) = changes::head(&child) else {
        return Ok(false);
    };
    let tree = run(
        root,
        &["--literal-pathspecs", "ls-tree", "-z", target, "--", path],
    )?;
    if !tree.status.success() || tree.stdout != format!("160000 commit {head}\t{path}\0").as_bytes()
    {
        return Ok(false);
    }
    let status = run(
        &child,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=normal",
            "--ignore-submodules=none",
        ],
    )?;
    Ok(status.status.success() && status.stdout.is_empty())
}

fn advance_parent(root: &Path, target: &str, files: &[changes::Change]) -> Result<()> {
    if !run(root, &["merge-base", "--is-ancestor", "HEAD", target])?
        .status
        .success()
    {
        return Err(GitError::UpdateSubmodule);
    }
    for file in files {
        if !child_matches(root, target, &file.path)? {
            return Err(GitError::UpdateSubmodule);
        }
    }
    integration::protect_tree(root, target)?;
    // With no local commits to replay, both strategies have the same fast-forward result.
    complete(
        root,
        actions::run(
            root,
            &["merge", "--ff-only", "--no-squash", "--no-edit", target],
        ),
    )
}

fn supports_autostash(root: &Path, strategy: &Strategy) -> Result<bool> {
    let operation = match strategy {
        Strategy::Merge | Strategy::FfOnly => "merge",
        Strategy::Rebase => "rebase",
    };
    // Capability detection is read-only; never retry a possibly executed integration with different flags.
    let help = command_options(root, false)
        .args([operation, "-h"])
        .stdin(Stdio::null())
        .output()
        .map_err(|_| GitError::Unavailable)?;
    let text =
        String::from_utf8_lossy(&help.stdout).into_owned() + &String::from_utf8_lossy(&help.stderr);
    Ok(text
        .split_whitespace()
        .any(|flag| matches!(flag, "--autostash" | "--[no-]autostash")))
}

pub(super) fn execute(
    root: &Path,
    request: &ActionRequest,
    tracking: &str,
    target: &str,
) -> Result<()> {
    let state = preflight(root)?;
    if state.files.iter().any(advanced_child) {
        return advance_parent(root, target, &state.files);
    }
    let files: Vec<_> = state.files.iter().filter(|file| !file.submodule).collect();
    let native = supports_autostash(root, &request.strategy)?;
    if !files.is_empty() {
        let paths: Vec<_> = files
            .iter()
            .flat_map(|file| std::iter::once(&file.path).chain(file.original_path.as_ref()))
            .cloned()
            .collect();
        file_actions::validate_removed(root, &state.files, &paths)?;
        let unstaged_only = files.iter().all(|file| file.status.starts_with(' '));
        update_backup::save(root, native && unstaged_only)?;
    }
    // Stash includes ordinary untracked files but leaves ignored files in place. Check
    // the destination after saving and restore any saved edits if integration is refused.
    if let Err(error) = integration::protect_tree(root, target) {
        finish(root)?;
        return Err(error);
    }
    let flag = if native { "--autostash" } else { "" };
    let result = match (&request.action, &request.strategy) {
        (_, Strategy::Rebase) => actions::run(root, &command_args(&["rebase", flag, target])),
        (_, Strategy::FfOnly) => actions::run(
            root,
            &command_args(&[
                "merge",
                "--ff-only",
                "--no-squash",
                "--no-edit",
                flag,
                target,
            ]),
        ),
        (Action::Update, _) => actions::update_merge(root, tracking, target, flag),
        _ => actions::run(root, &command_args(&["merge", "--no-edit", flag, target])),
    };
    complete(root, result)
}

fn complete(root: &Path, result: Result<bool>) -> Result<()> {
    // Conflicts during native restoration can accompany exit code 0. Inspect Git state, not output text.
    if integration::read_git(root)?.is_some() {
        return Err(GitError::Integrate);
    }
    let success = result?;
    if !success {
        if let Some(mut backup) = update_backup::read(root)?.filter(|backup| backup.native) {
            backup.phase = Phase::Review;
            backup.write(root)?;
            return Err(GitError::UpdateRestore);
        }
    }
    finish(root)?;
    if success {
        Ok(())
    } else {
        Err(GitError::Integrate)
    }
}

fn command_args<'a>(args: &[&'a str]) -> Vec<&'a str> {
    args.iter().copied().filter(|arg| !arg.is_empty()).collect()
}

pub(super) fn has_conflicts(root: &Path) -> Result<bool> {
    let result = run(root, &["ls-files", "--unmerged", "-z"])?;
    if !result.status.success() {
        return Err(GitError::Repository);
    }
    Ok(!result.stdout.is_empty())
}

/// Called after both the initial integration and a later Merge/Rebase continuation.
pub(super) fn finish(root: &Path) -> Result<()> {
    let Some(mut backup) = update_backup::read(root)? else {
        return Ok(());
    };
    // Git also retains autostashes after non-conflict failures, such as a locked index.
    // A changed stash ref is conservatively treated as incomplete restoration, never as success.
    if has_conflicts(root)?
        || (backup.native && update_backup::stash_head(root)? != backup.stash_before)
    {
        backup.phase = Phase::Review;
        backup.write(root)?;
        return Err(GitError::UpdateRestore);
    }
    if backup.phase != Phase::Saved {
        return Err(GitError::UpdateRestore);
    }
    if backup.native {
        return backup.finish(root, true);
    }
    let stash = backup.stash.clone().ok_or(GitError::UpdateRestore)?;
    // Keep the saved phase retryable when no writes were attempted.
    workspace::protect_stash(root, &stash, true).map_err(|_| GitError::UpdateRestore)?;
    // Persist before applying: after a crash, never silently apply the same changes a second time.
    backup.phase = Phase::Applying;
    backup.write(root)?;
    if !actions::run(root, &["stash", "apply", "--index", &stash])? {
        backup.phase = Phase::Review;
        backup.write(root)?;
        return Err(GitError::UpdateRestore);
    }
    backup.finish(root, true)
}

pub(super) fn resume(root: &Path) -> Result<()> {
    let backup = update_backup::read(root)?.ok_or(GitError::ConflictChanged)?;
    if has_conflicts(root)? {
        return Err(GitError::ConflictMarkers);
    }
    if backup.phase == Phase::Saved && !backup.native {
        return finish(root);
    }
    // Manual recovery / native autostash interruption: acknowledge only, retaining the durable backup.
    backup.finish(root, false)
}

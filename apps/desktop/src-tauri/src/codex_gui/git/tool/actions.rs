//! Remote actions use argument arrays, retain hooks, and protect edits before integration.
use super::super::{command_options, output, validate_branch};
use super::{branches, changes, commit, update, GitError, Result};
use serde::Deserialize;
use std::{path::Path, process::Stdio};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Action {
    Switch,
    Fetch,
    Pull,
    Update,
    Push,
}

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Strategy {
    #[default]
    Merge,
    Rebase,
    FfOnly,
}

#[derive(Deserialize)]
pub(crate) struct ActionRequest {
    pub(super) action: Action,
    head: Option<String>,
    branch: Option<String>,
    target: Option<String>,
    #[serde(default)]
    pub(super) strategy: Strategy,
}

impl ActionRequest {
    /// Only used after the extended workflow has checked the branch, head and destination.
    pub(super) fn for_integration(strategy: Strategy, update: bool) -> Self {
        Self {
            action: if update { Action::Update } else { Action::Pull },
            head: None,
            branch: None,
            target: None,
            strategy,
        }
    }

    pub(super) fn changes_worktree(&self) -> bool {
        matches!(self.action, Action::Switch | Action::Pull | Action::Update)
    }
}

pub(super) fn run(root: &Path, args: &[&str]) -> Result<bool> {
    command_options(root, false)
        .args([
            "-c",
            "credential.interactive=false",
            "-c",
            "merge.autoStash=false",
            "-c",
            "rebase.autoStash=false",
            "-c",
            "submodule.recurse=false",
            "-c",
            "core.editor=false",
        ])
        .env("GIT_MERGE_AUTOEDIT", "no")
        .env("GIT_SEQUENCE_EDITOR", "false")
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|status| status.success())
        .map_err(|_| GitError::Unavailable)
}

pub(super) fn switch(root: &Path, target: &str) -> Result<()> {
    let repository = branches::read(root)?;
    let branch = repository
        .branches
        .iter()
        .find(|branch| branch.r#ref == target && !branch.occupied)
        .ok_or(GitError::Checkout)?;
    let success = if branch.remote {
        let remote = repository
            .remotes
            .iter()
            .filter(|remote| branch.name.starts_with(&format!("{remote}/")))
            .max_by_key(|remote| remote.len())
            .ok_or(GitError::Branch)?;
        let local = &branch.name[remote.len() + 1..];
        validate_branch(root, local)?;
        run(
            root,
            &[
                "switch",
                "--no-overwrite-ignore",
                "--track",
                "-c",
                local,
                &branch.r#ref,
            ],
        )?
    } else {
        validate_branch(root, &branch.name)?;
        run(
            root,
            &[
                "switch",
                "--no-guess",
                "--no-overwrite-ignore",
                &branch.name,
            ],
        )?
    };
    if success {
        Ok(())
    } else {
        Err(GitError::Checkout)
    }
}

fn fetch(root: &Path, remote: Option<&str>) -> Result<()> {
    if output(root, &["remote"])?.is_empty() {
        return Err(GitError::Remote);
    }
    let mut args = vec!["fetch", "--no-recurse-submodules"];
    match remote {
        Some(remote) => args.extend(["--", remote]),
        None => args.push("--all"),
    }
    if run(root, &args)? {
        Ok(())
    } else {
        Err(GitError::Network)
    }
}

fn integrate(root: &Path, request: &ActionRequest) -> Result<()> {
    update::preflight(root)?;
    let upstream = branches::upstream(root)?;
    fetch(
        root,
        if matches!(request.action, Action::Update) {
            None
        } else {
            Some(&upstream.remote)
        },
    )?;
    // Fetch may take time. Recheck local state before changing files after an external Git operation.
    check_current(root, request)?;
    commit::require_idle(root)?;
    let target = output(root, &["rev-parse", "--verify", &upstream.tracking])
        .map_err(|_| GitError::Upstream)?;
    update::execute(root, request, &upstream.tracking, &target)
}

pub(super) fn update_merge(root: &Path, tracking: &str, target: &str, stash: &str) -> Result<bool> {
    let branch = tracking
        .strip_prefix("refs/remotes/")
        .ok_or(GitError::Upstream)?;
    // Keep the fetched commit pinned, but use the branch message accepted by commit-message hooks.
    let message = format!("Merge remote-tracking branch '{branch}'");
    let args = [
        "merge",
        "--ff",
        "--commit",
        "--no-squash",
        "--no-edit",
        stash,
        "-m",
        &message,
        target,
    ];
    run(
        root,
        &args
            .into_iter()
            .filter(|arg| !arg.is_empty())
            .collect::<Vec<_>>(),
    )
}

fn check_current(root: &Path, request: &ActionRequest) -> Result<()> {
    let branch = branches::current(root);
    if branch != request.branch || changes::head(root) != request.head {
        return Err(GitError::Changed);
    }
    Ok(())
}

pub(super) fn execute(root: &Path, request: &ActionRequest) -> Result<()> {
    check_current(root, request)?;
    if request.changes_worktree() && super::update_backup::read(root)?.is_some() {
        return Err(GitError::UpdatePending);
    }
    if !matches!(request.action, Action::Fetch) {
        commit::require_idle(root)?;
    }
    match request.action {
        Action::Switch => switch(root, request.target.as_deref().ok_or(GitError::Branch)?),
        Action::Pull | Action::Update => integrate(root, request),
        Action::Push => push(root, request.head.as_deref()),
        Action::Fetch => fetch(root, None),
    }
}

fn push(root: &Path, head: Option<&str>) -> Result<()> {
    let upstream = branches::upstream(root)?;
    let mirror = format!("remote.{}.mirror=false", upstream.remote);
    let refspec = format!("{}:{}", head.ok_or(GitError::Upstream)?, upstream.source);
    if run(
        root,
        &[
            "-c",
            &mirror,
            "push",
            "--no-force",
            "--no-follow-tags",
            "--recurse-submodules=no",
            "--",
            &upstream.remote,
            &refspec,
        ],
    )? {
        Ok(())
    } else {
        Err(GitError::Push)
    }
}

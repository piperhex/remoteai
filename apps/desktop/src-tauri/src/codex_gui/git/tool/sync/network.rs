//! Bound the protocol set for transfers, including nested clones. Do not pass URLs that
//! may contain credentials through process arguments when inspecting configured push URLs.
use super::super::super::command_options;
use super::{output, Destination, GitError, Result};
use std::{
    path::Path,
    process::{Command, Stdio},
};

fn command(root: &Path, clone: bool, read: bool) -> Command {
    let mut command = command_options(root, read);
    let protocols = if clone {
        "ssh:https"
    } else {
        "file:git:http:https:ssh"
    };
    let existing = std::env::var("GIT_ALLOW_PROTOCOL").ok();
    let allowed: Vec<_> = protocols
        .split(':')
        .filter(|name| {
            existing
                .as_ref()
                .is_none_or(|set| set.split(':').any(|item| item == *name))
        })
        .collect();
    command
        .args([
            "-c",
            "credential.interactive=false",
            "-c",
            "core.editor=false",
        ])
        .env("GIT_ALLOW_PROTOCOL", allowed.join(":"))
        .stdin(Stdio::null())
        .stderr(Stdio::null());
    command
}

pub(super) fn run(root: &Path, args: &[&str], error: GitError) -> Result<()> {
    let status = command(root, args.first() == Some(&"clone"), false)
        .args(args)
        .stdout(Stdio::null())
        .status()
        .map_err(|_| GitError::Unavailable)?;
    if status.success() {
        Ok(())
    } else {
        Err(error)
    }
}

/// A remote can be configured to fetch from one repository and push to another. Query the
/// actual push endpoint so a matching fetch ref cannot authorize a different destination.
pub(super) fn confirm_tip(root: &Path, destination: &Destination, push: bool) -> Result<()> {
    let reference = format!("refs/heads/{}", destination.target);
    let mut git = command(root, false, true);
    let alias;
    let remote = if push {
        let endpoint = output(
            root,
            &["remote", "get-url", "--push", "--", &destination.remote],
        )?;
        alias = format!("remoteai-probe-{}", uuid::Uuid::new_v4());
        git.env("REMOTEAI_GIT_PUSH_URL", endpoint).arg(format!(
            "--config-env=remote.{alias}.url=REMOTEAI_GIT_PUSH_URL"
        ));
        &alias
    } else {
        &destination.remote
    };
    let result = git
        .args([
            "ls-remote",
            "--refs",
            "--heads",
            "--exit-code",
            "--",
            remote,
            &reference,
        ])
        .output()
        .map_err(|_| GitError::Unavailable)?;
    let advertised = if result.status.success() {
        let text = String::from_utf8(result.stdout).map_err(|_| GitError::Network)?;
        let row = text.trim().split_once('\t').ok_or(GitError::Network)?;
        if row.1 != reference {
            return Err(GitError::Network);
        }
        Some(row.0.to_owned())
    } else if result.status.code() == Some(2) {
        None
    } else {
        return Err(GitError::Network);
    };
    if advertised != destination.expected {
        return Err(GitError::Sync("client.gitSync.targetChanged"));
    }
    Ok(())
}

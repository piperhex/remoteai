//! Bound the protocol set for transfers, including nested clones. Do not pass URLs that
//! may contain credentials through process arguments when inspecting configured push URLs.
use super::super::super::command_options;
use super::{output, Destination, GitError, Result};
use std::{
    path::Path,
    process::{Command, Stdio},
};

pub(super) fn command(root: &Path, clone: bool, read: bool) -> Command {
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
    let mut git = command(root, args.first() == Some(&"clone"), false);
    configure_transfer(&mut git, root, args)?;
    let status = git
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

/// Use an independent process for each endpoint when a repository has saved
/// credentials. An SSH identity for one origin must never reach another remote.
pub(in crate::codex_gui::git::tool) fn fetch_all(root: &Path) -> Result<()> {
    let markers = super::run(
        root,
        &[
            "config",
            "--local",
            "--name-only",
            "--get-regexp",
            r"^remoteai\.[0-9a-f]+\.login$",
        ],
    )?;
    if markers.stdout.is_empty() {
        return run(
            root,
            &["fetch", "--all", "--no-recurse-submodules"],
            GitError::Network,
        );
    }
    let remotes = output(root, &["remote"])?;
    let mut append = false;
    let mut failed = false;
    for name in remotes.lines() {
        if skip_fetch(root, name)? {
            continue;
        }
        let mut args = vec!["fetch", "--no-recurse-submodules"];
        if append {
            args.push("--append");
        }
        args.extend(["--", name]);
        match run(root, &args, GitError::Network) {
            Ok(()) => append = true,
            Err(GitError::Network) => failed = true,
            Err(error) => return Err(error),
        }
    }
    if failed {
        Err(GitError::Network)
    } else {
        Ok(())
    }
}

fn skip_fetch(root: &Path, remote: &str) -> Result<bool> {
    for setting in ["skipFetchAll", "skipDefaultUpdate"] {
        let key = format!("remote.{remote}.{setting}");
        let flag = super::run(root, &["config", "--bool", "--get", &key])?;
        match flag.status.code() {
            Some(0) => return Ok(flag.stdout.trim_ascii() == b"true"),
            Some(1) => continue,
            _ => return Err(GitError::Network),
        }
    }
    Ok(false)
}

pub(in crate::codex_gui::git::tool) fn configure_transfer(
    git: &mut Command,
    root: &Path,
    args: &[&str],
) -> Result<()> {
    let Some(index) = args
        .iter()
        .position(|arg| *arg != "-c" && !arg.contains('='))
    else {
        return Ok(());
    };
    let push = args[index] == "push";
    if !push && args[index] != "fetch" {
        return Ok(());
    }
    if let Some(remote) = args.windows(2).find(|pair| pair[0] == "--") {
        super::project::use_saved(git, root, remote[1], push)?;
    }
    Ok(())
}

/// A remote can be configured to fetch from one repository and push to another. Query the
/// actual push endpoint so a matching fetch ref cannot authorize a different destination.
pub(super) fn confirm_tip(root: &Path, destination: &Destination, push: bool) -> Result<()> {
    let reference = format!("refs/heads/{}", destination.target);
    let mut git = command(root, false, true);
    super::project::use_saved(&mut git, root, &destination.remote, push)?;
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

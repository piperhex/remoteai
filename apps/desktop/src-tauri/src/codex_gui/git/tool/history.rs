use super::super::{command, output};
use super::{changes, commit_files, validate_path, GitError, Result};
use serde::{Deserialize, Serialize};
use std::{
    io::Read,
    path::Path,
    process::{Command, Stdio},
};

pub(super) const DIFF_BYTES: u64 = 256 * 1024;
pub(super) const HISTORY_BYTES: u64 = 1024 * 1024;
pub(super) const PAGE_SIZE: usize = 80;
// Keep user-visible tips, including detached HEAD. Stash, notes and safety refs are separate tools.
pub(super) const TIPS: [&str; 4] = ["--branches", "--remotes", "--tags", "HEAD"];
pub(super) const ORDER: &str = "--date-order";
pub(super) const FORMAT: &str = "--format=%H%x00%P%x00%an%x00%aI%x00%s%x00%D%x00%cI%x00%ae";

#[cfg(test)]
mod tests;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ReviewScope {
    Staged,
    Unstaged,
}

pub(super) fn workspace_diff(root: &Path, path: &str, scope: ReviewScope) -> Result<Diff> {
    validate_path(path)?;
    let status = super::super::run(
        root,
        &[
            "--no-optional-locks",
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
            "--ignore-submodules=none",
            "--find-renames",
        ],
    )?;
    if !status.status.success() {
        return Err(GitError::Repository);
    }
    let files = changes::parse(&status.stdout)?;
    let side = match scope {
        ReviewScope::Staged => 0,
        ReviewScope::Unstaged => 1,
    };
    let file = files
        .iter()
        .find(|file| {
            file.path == path
                && file.status.as_bytes()[side] != b' '
                && (side == 1 || file.status != "??")
        })
        .ok_or(GitError::Changed)?;
    let code = file.status.as_bytes()[side];
    let mut args = vec![
        "-c",
        "core.quotePath=false",
        "--no-pager",
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "--find-renames",
        "--ignore-submodules=none",
    ];
    if file.status == "??" {
        if root
            .join(path)
            .symlink_metadata()
            .is_ok_and(|entry| entry.is_dir())
        {
            return Ok(Diff {
                text: String::new(),
                truncated: false,
            });
        }
        args.extend(["--no-index", "--", "/dev/null", path]);
    } else {
        if side == 0 {
            args.push("--cached");
        }
        args.extend(["--", path]);
        if matches!(code, b'R' | b'C') {
            args.extend(file.original_path.as_deref());
        }
    }
    read_diff(root, &args)
}

#[derive(Serialize)]
pub(crate) struct Diff {
    pub(super) text: String,
    pub(super) truncated: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct History {
    pub(super) commits: Vec<Commit>,
    pub(super) has_more: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Commit {
    pub(super) hash: String,
    pub(super) parents: Vec<String>,
    pub(super) author: String,
    pub(super) date: String,
    pub(super) subject: String,
    pub(super) refs: Vec<String>,
    pub(super) commit_date: String,
    pub(super) is_mine: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    decorations: Vec<Decoration>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) on_current_branch: Option<bool>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
enum RefKind {
    Head,
    Local,
    Remote,
    Tag,
}

#[derive(Serialize)]
struct Decoration {
    kind: RefKind,
    name: String,
}

// Preserve the legacy short strings. The namespace lets new clients distinguish e.g.
// a local feature/x from a remote branch even when listing a nested repository.
fn decoration(value: &str) -> Option<(String, Decoration)> {
    let (kind, name, label) = if let Some(name) = value.strip_prefix("HEAD -> refs/heads/") {
        (RefKind::Head, name, format!("HEAD -> {name}"))
    } else if value == "HEAD" {
        (RefKind::Head, value, value.to_owned())
    } else if let Some(name) = value.strip_prefix("refs/heads/") {
        (RefKind::Local, name, name.to_owned())
    } else if let Some(name) = value.strip_prefix("refs/remotes/") {
        (RefKind::Remote, name, name.to_owned())
    } else {
        let name = value.strip_prefix("tag: refs/tags/")?;
        (RefKind::Tag, name, format!("tag: {name}"))
    };
    Some((
        label,
        Decoration {
            kind,
            name: name.to_owned(),
        },
    ))
}

pub(super) fn bounded(root: &Path, args: &[&str], limit: u64) -> Result<(Vec<u8>, bool)> {
    let mut git = command(root);
    git.args(args).env("GIT_LITERAL_PATHSPECS", "1");
    bounded_command(git, limit, args.contains(&"--no-index"))
}

pub(super) fn bounded_command(
    mut command: Command,
    limit: u64,
    no_index: bool,
) -> Result<(Vec<u8>, bool)> {
    let mut child = command
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .stdin(Stdio::null())
        .spawn()
        .map_err(|_| GitError::Unavailable)?;
    let mut bytes = Vec::new();
    let read = child
        .stdout
        .take()
        .ok_or(GitError::Operation)?
        .take(limit + 1)
        .read_to_end(&mut bytes);
    let truncated = bytes.len() as u64 > limit;
    if truncated || read.is_err() {
        // The process can finish between reaching the limit and kill; wait still reaps it.
        if let Err(error) = child.kill() {
            eprintln!("Git output reader cleanup: {error}");
        }
    }
    let status = child.wait().map_err(|_| GitError::Operation)?;
    read.map_err(|_| GitError::Operation)?;
    let difference = no_index && status.code() == Some(1);
    if !truncated && !status.success() && !difference {
        return Err(GitError::Operation);
    }
    bytes.truncate(limit as usize);
    Ok((bytes, truncated))
}

pub(super) fn diff(root: &Path, path: &str, commit: Option<&str>) -> Result<Diff> {
    if !path.is_empty() {
        validate_path(path)?;
    }
    if let Some(hash) = commit {
        return committed_diff(root, path, hash);
    }
    working_diff(root, path, None).map(|(diff, _)| diff)
}

/// Return the original path and commit used for this exact working-tree comparison.
pub(super) fn working_diff(
    root: &Path,
    path: &str,
    version: Option<&str>,
) -> Result<(Diff, changes::DiffBase)> {
    let current = changes::read(root)?;
    let file = current
        .files
        .iter()
        .find(|file| file.path == path)
        .ok_or(GitError::Changed)?;
    let mut args = vec![
        "--no-pager",
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
    ];
    if let Some(expected) = version {
        if file.version != expected || file.submodule || file.conflict {
            return Err(GitError::Changed);
        }
        args.push("--full-index");
    }
    if file.status == "??" || current.head.is_none() {
        args.extend(["--no-index", "--", "/dev/null", path]);
    } else {
        args.extend(["HEAD", "--", path]);
        if let Some(original) = &file.original_path {
            args.push(original);
        }
    }
    let diff = read_diff(root, &args)?;
    Ok((diff, file.diff_base(current.head.as_deref())))
}

fn committed_diff(root: &Path, path: &str, hash: &str) -> Result<Diff> {
    commit_files::validate_commit(hash)?;
    let mut args = vec![
        "--no-pager",
        "show",
        "--format=",
        "--first-parent",
        "--find-renames",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        hash,
        "--",
    ];
    let committed;
    if !path.is_empty() {
        committed = commit_files::read(root, hash)?;
        let file = committed
            .iter()
            .find(|file| file.path == path)
            .ok_or(GitError::File)?;
        args.push(path);
        if let Some(original) = &file.original_path {
            args.push(original);
        }
    }
    read_diff(root, &args)
}

pub(super) fn read_diff(root: &Path, args: &[&str]) -> Result<Diff> {
    let (bytes, truncated) = bounded(root, args, DIFF_BYTES)?;
    Ok(Diff {
        text: String::from_utf8_lossy(&bytes).into_owned(),
        truncated,
    })
}

pub(super) fn read(root: &Path, skip: usize) -> Result<History> {
    if skip > 100_000 {
        return Err(GitError::File);
    }
    if changes::head(root).is_none() {
        return Ok(History {
            commits: Vec::new(),
            has_more: false,
        });
    }
    let skip = format!("--skip={skip}");
    let count = format!("--max-count={}", PAGE_SIZE + 1);
    let mut args = vec![
        "log",
        "--no-show-signature",
        ORDER,
        "-z",
        &skip,
        &count,
        FORMAT,
    ];
    args.extend(TIPS);
    args.push("--");
    read_log(root, &args, GitError::Operation)
}

pub(super) fn read_log(root: &Path, args: &[&str], overflow: GitError) -> Result<History> {
    let mut command_args = args.to_vec();
    command_args.insert(1, "--decorate=full");
    let (bytes, truncated) = bounded(root, &command_args, HISTORY_BYTES)?;
    if truncated {
        return Err(overflow);
    }
    // Email is only used here to identify the configured author. Do not send it to clients.
    let email = output(root, &["config", "--get", "user.email"]).ok();
    Ok(parse_history(&bytes, email.as_deref()))
}

fn parse_history(bytes: &[u8], email: Option<&str>) -> History {
    let text = String::from_utf8_lossy(bytes);
    let fields: Vec<_> = text.split_terminator('\0').collect();
    let mut commits: Vec<_> = fields
        .as_chunks::<8>()
        .0
        .iter()
        .map(|row| {
            let (refs, decorations) = row[5].split(", ").filter_map(decoration).unzip();
            Commit {
                hash: row[0].to_owned(),
                parents: row[1].split_whitespace().map(str::to_owned).collect(),
                author: row[2].to_owned(),
                date: row[3].to_owned(),
                subject: row[4].to_owned(),
                refs,
                commit_date: row[6].to_owned(),
                is_mine: email
                    .is_some_and(|value| !value.is_empty() && value.eq_ignore_ascii_case(row[7])),
                decorations,
                on_current_branch: None,
            }
        })
        .collect();
    let has_more = commits.len() > PAGE_SIZE;
    commits.truncate(PAGE_SIZE);
    History { commits, has_more }
}

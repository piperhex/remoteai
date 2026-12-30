//! Paging and filtering happen in Git so a search reaches commits outside the loaded graph.
use super::{changes, history, revision, validate_path, GitError, Result};
use crate::codex_gui::git::{output, run};
use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use std::path::Path;

pub(super) use super::history::FORMAT;
const INVALID_QUERY: &str = "client.gitTimeline.invalidQuery";
const UNKNOWN_REF: &str = "client.gitTimeline.unknownRef";
const MAX_QUERY_BYTES: usize = 1024;
const MAX_PATH_BYTES: usize = 4096;

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Filters {
    text: String,
    author: String,
    branch: String,
    since: String,
    until: String,
    path: String,
    match_case: bool,
    first_parent: bool,
    hide_merges: bool,
}

#[derive(Serialize)]
pub(crate) struct Details {
    commit: history::Commit,
    message: String,
    branches: Vec<String>,
}

fn checked(value: &str) -> Result<&str> {
    if value.len() > MAX_QUERY_BYTES || value.contains(['\0', '\r', '\n']) {
        return Err(GitError::Timeline(INVALID_QUERY));
    }
    Ok(value.trim())
}

fn date(value: &str) -> Result<Option<NaiveDate>> {
    if value.is_empty() {
        return Ok(None);
    }
    let parsed = NaiveDate::parse_from_str(value, "%Y-%m-%d")
        .map_err(|_| GitError::Timeline(INVALID_QUERY))?;
    if parsed.to_string() != value || value.len() != 10 {
        return Err(GitError::Timeline(INVALID_QUERY));
    }
    Ok(Some(parsed))
}

fn is_hash(text: &str) -> bool {
    (4..=64).contains(&text.len()) && text.bytes().all(|c| c.is_ascii_hexdigit())
}

fn ref_hash(root: &Path, name: &str) -> Result<Option<String>> {
    let revision = format!("{name}^{{commit}}");
    let check = run(
        root,
        &[
            "rev-parse",
            "--verify",
            "--quiet",
            "--end-of-options",
            &revision,
        ],
    )?;
    if !check.status.success() {
        return Ok(None);
    }
    let hash = String::from_utf8(check.stdout).map_err(|_| GitError::Timeline(UNKNOWN_REF))?;
    super::commit_files::validate_commit(hash.trim())?;
    Ok(Some(hash.trim().to_owned()))
}

/// Resolve an exact tag, branch, or hex object prefix. Never pass arbitrary revision expressions to Git.
pub(super) fn resolve(root: &Path, target: &str) -> Result<String> {
    let target = checked(target)?;
    let error = || GitError::Timeline(UNKNOWN_REF);
    if target.is_empty() || target.starts_with('-') {
        return Err(error());
    }
    if target == "HEAD" || is_hash(target) {
        if let Some(hash) = ref_hash(root, target)? {
            return Ok(hash);
        }
    }
    let mut matched = None;
    for prefix in ["refs/heads/", "refs/tags/", "refs/remotes/"] {
        let name = if target.starts_with("refs/") {
            if !target.starts_with(prefix) {
                continue;
            }
            target.to_owned()
        } else {
            format!("{prefix}{target}")
        };
        if !run(root, &["check-ref-format", &name])?.status.success() {
            continue;
        }
        if let Some(hash) = ref_hash(root, &name)? {
            if matched.as_ref().is_some_and(|value| value != &hash) {
                return Err(GitError::Timeline("client.gitTimeline.ambiguousRef"));
            }
            matched = Some(hash);
        }
    }
    matched.ok_or_else(error)
}

pub(super) fn page(root: &Path, args: &[&str]) -> Result<history::History> {
    history::read_log(
        root,
        args,
        GitError::Timeline("client.gitTimeline.resultTooLarge"),
    )
}

pub(super) fn one(root: &Path, commit: &str) -> Result<history::Commit> {
    revision::validate_commit(root, commit)?;
    page(
        root,
        &[
            "log",
            "--no-show-signature",
            "-1",
            "-z",
            FORMAT,
            commit,
            "--",
        ],
    )?
    .commits
    .pop()
    .ok_or(GitError::Changed)
}

fn dates(filters: &Filters) -> Result<Vec<String>> {
    let since = date(&filters.since)?;
    let until = date(&filters.until)?;
    if matches!((since, until), (Some(a), Some(b)) if a > b) {
        return Err(GitError::Timeline(INVALID_QUERY));
    }
    let mut args = vec![];
    if let Some(day) = since {
        args.push(format!("--since-as-filter={day}T00:00:00"));
    }
    if let Some(day) = until {
        args.push(format!("--until={day}T23:59:59"));
    }
    Ok(args)
}

fn matches(root: &Path, filters: &Filters, args: &mut Vec<String>) -> Result<()> {
    let text = checked(&filters.text)?;
    let author = checked(&filters.author)?;
    let branch = checked(&filters.branch)?;
    let hash = if is_hash(text) {
        ref_hash(root, text)?
    } else {
        None
    };
    if !author.is_empty() {
        args.push(format!("--author={author}"));
    }
    if hash.is_none() && !text.is_empty() {
        args.push(format!("--grep={text}"));
    }
    let tip = if branch.is_empty() {
        None
    } else {
        Some(resolve(root, branch)?)
    };
    if let Some(commit) = hash {
        if let Some(tip) = tip {
            if !run(root, &["merge-base", "--is-ancestor", &commit, &tip])?
                .status
                .success()
            {
                // Empty range when the requested branch cannot reach this commit.
                args.push(format!("{tip}..{tip}"));
                return Ok(());
            }
        }
        args.extend(["--no-walk".into(), commit]);
    } else if let Some(tip) = tip {
        args.push(tip);
    } else {
        args.extend(history::TIPS.map(str::to_owned));
    }
    Ok(())
}

pub(super) fn search(root: &Path, filters: Filters, skip: usize) -> Result<history::History> {
    if skip > 1_000_000 || filters.path.len() > MAX_PATH_BYTES {
        return Err(GitError::Timeline(INVALID_QUERY));
    }
    if changes::head(root).is_none() {
        return Ok(history::History {
            commits: vec![],
            has_more: false,
        });
    }
    let mut args = [
        "log",
        "--no-show-signature",
        "--fixed-strings",
        history::ORDER,
        "-z",
        FORMAT,
    ]
    .map(str::to_owned)
    .to_vec();
    args.extend([
        format!("--skip={skip}"),
        format!("--max-count={}", history::PAGE_SIZE + 1),
    ]);
    if !filters.match_case {
        args.push("--regexp-ignore-case".into());
    }
    if filters.first_parent {
        args.push("--first-parent".into());
    }
    if filters.hide_merges {
        args.push("--no-merges".into());
    }
    args.extend(dates(&filters)?);
    matches(root, &filters, &mut args)?;
    args.push("--".into());
    if !filters.path.is_empty() {
        validate_path(&filters.path)?;
        args.push(filters.path);
    }
    let mut result = page(root, &args.iter().map(String::as_str).collect::<Vec<_>>())?;
    mark_current_branch(root, &mut result.commits)?;
    Ok(result)
}

/// Filtered rows may lack a path to HEAD in the visible graph. Check a page in one walk
/// instead of running merge-base for every matching commit.
pub(super) fn mark_current_branch(root: &Path, commits: &mut [history::Commit]) -> Result<()> {
    if commits.is_empty() {
        return Ok(());
    }
    let mut args = vec!["rev-list"];
    args.extend(commits.iter().map(|commit| commit.hash.as_str()));
    args.extend(["--not", "HEAD", "--"]);
    let (bytes, truncated) = history::bounded(root, &args, history::HISTORY_BYTES)?;
    if !truncated {
        let text = String::from_utf8_lossy(&bytes);
        let outside = text.lines().collect::<std::collections::HashSet<_>>();
        for commit in commits {
            commit.on_current_branch = Some(!outside.contains(commit.hash.as_str()));
        }
    }
    Ok(())
}

/// `git cherry` compares patches as well as ancestry. Run only on explicit request.
pub(super) fn unpicked(root: &Path, branch: &str) -> Result<Vec<String>> {
    let tip = resolve(root, branch)?;
    let args = ["cherry", "HEAD", &tip];
    let (bytes, truncated) = history::bounded(root, &args, history::HISTORY_BYTES)?;
    if truncated {
        return Err(GitError::Timeline("client.gitTimeline.resultTooLarge"));
    }
    Ok(String::from_utf8_lossy(&bytes)
        .lines()
        .filter_map(|line| line.strip_prefix("+ ").map(str::to_owned))
        .collect())
}

pub(super) fn details(root: &Path, hash: &str) -> Result<Details> {
    let commit = one(root, hash)?;
    let args = [
        "show",
        "--no-patch",
        "--no-show-signature",
        "--format=%B",
        hash,
        "--",
    ];
    let (bytes, truncated) = history::bounded(root, &args, history::DIFF_BYTES)?;
    if truncated {
        return Err(GitError::Timeline("client.gitTimeline.resultTooLarge"));
    }
    let message = String::from_utf8_lossy(&bytes).trim_end().to_owned();
    let branches = output(
        root,
        &[
            "for-each-ref",
            "--count=200",
            "--format=%(refname:short)",
            "--contains",
            hash,
            "refs/heads/",
            "refs/remotes/",
        ],
    )?
    .lines()
    .map(str::to_owned)
    .collect();
    Ok(Details {
        commit,
        message,
        branches,
    })
}

pub(super) fn compare(root: &Path, input: Compare) -> Result<history::Diff> {
    revision::validate_commit(root, &input.from)?;
    let mut args = vec![
        "-c",
        "core.quotePath=false",
        "--no-pager",
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "--find-renames",
    ];
    if input.ignore_whitespace {
        args.push("--ignore-all-space");
    }
    args.push(&input.from);
    if let Some(to) = &input.to {
        revision::validate_commit(root, to)?;
        args.push(to);
    }
    args.push("--");
    if let Some(path) = &input.path {
        validate_path(path)?;
        args.push(path);
    }
    history::read_diff(root, &args)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Compare {
    from: String,
    to: Option<String>,
    path: Option<String>,
    #[serde(default)]
    ignore_whitespace: bool,
}

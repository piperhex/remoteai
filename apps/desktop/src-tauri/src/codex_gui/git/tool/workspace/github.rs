//! The GitHub client authenticates on the host. Only allowlisted operations and bounded DTOs cross IPC.
use super::{
    changes, check_head, commit_files, validate_branch, validate_path, GitError, Request, Response,
    Result, LARGE, NO_DATA, STALE,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{path::Path, process::Stdio, time::Duration};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

mod checkout;
mod creation;
mod review;
mod target;

pub(super) use creation::Creation;

const FIELDS: &str =
    "number,title,url,state,isDraft,headRefOid,baseRefName,baseRefOid,headRefName,author";
const LIMIT: u64 = 4 * 1024 * 1024;
const UNCONFIRMED: GitError = GitError::Workspace("client.gitExtras.githubUnknown");
const REJECTED: GitError = GitError::Workspace("client.gitExtras.githubFailed");
const BAD_INPUT: GitError = GitError::Workspace("client.gitExtras.prInput");

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum State {
    Open,
    Closed,
    Merged,
    All,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum MergeStyle {
    Merge,
    Squash,
    Rebase,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Decision {
    Comment,
    Approve,
    RequestChanges,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Target {
    number: u32,
    oid: String,
    #[serde(default)]
    url: String,
    #[serde(default)]
    base: String,
    #[serde(default, rename = "baseOid")]
    base_oid: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Line {
    path: String,
    line: u32,
    side: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Summary {
    number: u32,
    title: String,
    url: String,
    state: String,
    is_draft: bool,
    head_ref_oid: String,
    base_ref_name: String,
    base_ref_oid: String,
    head_ref_name: String,
    author: Option<Author>,
}

#[derive(Serialize, Deserialize)]
struct Author {
    login: String,
}

#[derive(Serialize, Deserialize)]
struct File {
    path: String,
    additions: u32,
    deletions: u32,
}

#[derive(Serialize)]
struct Check {
    name: String,
    status: String,
}
#[derive(Serialize)]
struct Review {
    author: String,
    state: String,
}
#[derive(Serialize)]
struct Note {
    author: String,
    body: String,
    path: Option<String>,
    line: Option<u64>,
    side: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Details {
    #[serde(flatten)]
    summary: Summary,
    body: String,
    files: Vec<File>,
    checks: Vec<Check>,
    notes: Vec<Note>,
    reviews: Vec<Review>,
    mergeable: String,
    review_decision: String,
    more_notes: bool,
}

fn gh(root: &Path, args: &[&str], payload: Option<Value>) -> Result<Vec<u8>> {
    let write = payload.is_some();
    tauri::async_runtime::block_on(async {
        let mut cmd = tokio::process::Command::new("gh");
        cmd.current_dir(root)
            .args(args)
            .kill_on_drop(true)
            .env_remove("GH_REPO")
            .env_remove("GIT_DIR")
            .env_remove("GIT_WORK_TREE")
            .env_remove("GIT_INDEX_FILE")
            .env_remove("GIT_COMMON_DIR")
            .env_remove("GIT_PREFIX")
            .env_remove("GIT_OBJECT_DIRECTORY")
            .env_remove("GIT_ALTERNATE_OBJECT_DIRECTORIES")
            .env("GH_PROMPT_DISABLED", "1")
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GH_NO_UPDATE_NOTIFIER", "1")
            .env("GH_PAGER", "")
            .stdin(if write { Stdio::piped() } else { Stdio::null() })
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        crate::codex_gui::platform::hide_window(&mut cmd);
        let mut child = cmd.spawn().map_err(|_| GitError::ReviewGithub)?;
        let unknown = || {
            if write {
                UNCONFIRMED
            } else {
                GitError::ReviewGithub
            }
        };
        let task = async {
            if let Some(input) = payload {
                let mut stdin = child.stdin.take().ok_or(BAD_INPUT)?;
                stdin
                    .write_all(&serde_json::to_vec(&input).map_err(|_| BAD_INPUT)?)
                    .await
                    .map_err(|_| unknown())?;
            }
            let mut bytes = Vec::new();
            child
                .stdout
                .take()
                .ok_or_else(unknown)?
                .take(LIMIT + 1)
                .read_to_end(&mut bytes)
                .await
                .map_err(|_| unknown())?;
            if bytes.len() as u64 > LIMIT {
                return Err(if write { UNCONFIRMED } else { LARGE });
            }
            if !child.wait().await.map_err(|_| unknown())?.success() {
                return Err(if write {
                    REJECTED
                } else {
                    GitError::ReviewGithub
                });
            }
            Ok(bytes)
        };
        tokio::time::timeout(Duration::from_secs(45), task)
            .await
            .map_err(|_| unknown())?
    })
}

fn read(root: &Path, args: &[&str]) -> Result<Value> {
    serde_json::from_slice(&gh(root, args, None)?).map_err(|_| GitError::ReviewGithub)
}

fn list(root: &Path, state: State, query: String, limit: usize) -> Result<Response> {
    if query.len() > 512 || query.chars().any(char::is_control) || !(1..=200).contains(&limit) {
        return Err(BAD_INPUT);
    }
    let limit = limit.to_string();
    let state = serde_json::to_value(state).map_err(|_| BAD_INPUT)?;
    let mut args = vec![
        "pr",
        "list",
        "--state",
        state.as_str().ok_or(BAD_INPUT)?,
        "--limit",
        &limit,
        "--json",
        FIELDS,
    ];
    if !query.trim().is_empty() {
        args.extend(["--search", query.trim()]);
    }
    let prs =
        serde_json::from_slice(&gh(root, &args, None)?).map_err(|_| GitError::ReviewGithub)?;
    Ok(Response::PullRequests { prs })
}

fn rows<'a>(value: &'a Value, key: &str) -> impl Iterator<Item = &'a Value> {
    value[key].as_array().into_iter().flatten()
}

fn field(value: &Value, keys: &[&str]) -> String {
    keys.iter()
        .find_map(|key| value[*key].as_str().filter(|s| !s.is_empty()))
        .unwrap_or_default()
        .to_owned()
}

fn note(value: &Value) -> Note {
    Note {
        author: value["user"]["login"]
            .as_str()
            .or(value["author"]["login"].as_str())
            .unwrap_or_default()
            .to_owned(),
        body: field(value, &["body"]),
        path: value["path"].as_str().map(str::to_owned),
        line: value["line"].as_u64(),
        side: value["side"].as_str().map(str::to_owned),
    }
}

fn details(value: Value, inline: Value) -> Result<Details> {
    let summary = serde_json::from_value(value.clone()).map_err(|_| GitError::ReviewGithub)?;
    let files =
        serde_json::from_value(value["files"].clone()).map_err(|_| GitError::ReviewGithub)?;
    let checks = rows(&value, "statusCheckRollup")
        .map(|c| Check {
            name: field(c, &["name", "context"]),
            status: field(c, &["conclusion", "state", "status"]),
        })
        .collect();
    let reviews = rows(&value, "reviews")
        .map(|r| Review {
            author: field(&r["author"], &["login"]),
            state: field(r, &["state"]),
        })
        .collect();
    let comments = inline.as_array().ok_or(GitError::ReviewGithub)?;
    let notes = rows(&value, "comments")
        .chain(rows(&value, "reviews"))
        .chain(comments)
        .map(note)
        .filter(|n| !n.body.is_empty())
        .collect();
    Ok(Details {
        summary,
        files,
        checks,
        notes,
        reviews,
        body: field(&value, &["body"]),
        mergeable: field(&value, &["mergeable"]),
        review_decision: field(&value, &["reviewDecision"]),
        more_notes: comments.len() >= 100,
    })
}

fn view(root: &Path, number: u32) -> Result<Response> {
    if number == 0 {
        return Err(BAD_INPUT);
    }
    let fields =
        format!("{FIELDS},body,files,comments,reviews,statusCheckRollup,mergeable,reviewDecision");
    let value = read(
        root,
        &["pr", "view", &number.to_string(), "--json", &fields],
    )?;
    let summary: Summary =
        serde_json::from_value(value.clone()).map_err(|_| GitError::ReviewGithub)?;
    if summary.number != number {
        return Err(STALE);
    }
    let repo = summary.repository()?;
    let inline = repo.read(root, &format!("pulls/{number}/comments?per_page=100"))?;
    Ok(Response::PullRequest {
        pr: Box::new(details(value, inline)?),
    })
}

fn file_patch(root: &Path, pr: &Target, path: &str) -> Result<String> {
    validate_path(path)?;
    let repo = target::verify(root, pr, false)?;
    for i in 1..=30 {
        let files = repo.read(
            root,
            &format!("pulls/{}/files?per_page=100&page={i}", pr.number),
        )?;
        let files = files.as_array().ok_or(GitError::ReviewGithub)?;
        if let Some(file) = files.iter().find(|f| f["filename"] == path) {
            let text = file["patch"].as_str().ok_or(NO_DATA)?.to_owned();
            target::verify(root, pr, false)?;
            return Ok(text);
        }
        if files.len() < 100 {
            break;
        }
    }
    Err(STALE)
}

fn check_local(root: &Path, head: &str, branch: Option<&str>) -> Result<()> {
    check_head(root, head)?;
    super::ensure_idle(root)?;
    super::validate_index(root)?;
    let state = changes::read(root)?;
    if state.head.as_deref() != Some(head) || state.branch.as_deref() != branch {
        return Err(STALE);
    }
    if !state.files.is_empty() || state.integration.is_some() {
        return Err(GitError::ReviewDirty);
    }
    Ok(())
}

pub(super) fn execute(root: &Path, request: Request) -> Result<Response> {
    match request {
        Request::PullRequests {
            state,
            query,
            limit,
        } => list(root, state, query, limit),
        Request::PrDetails { number } => view(root, number),
        Request::PullDiff { pr, path } => super::patch::preview(file_patch(root, &pr, &path)?),
        Request::PrCreateTarget => Ok(Response::PrCreateTarget {
            target: Box::new(creation::prepare(root)?),
        }),
        Request::NewPr {
            head,
            target,
            title,
            body,
            draft,
            base,
        } => creation::create(
            root,
            head,
            *target,
            creation::Form {
                title,
                body,
                draft,
                base,
            },
        ),
        Request::PrReview {
            pr,
            decision,
            body,
            line,
        } => review::submit(root, pr, decision, body, line),
        Request::PrCheckout { pr, head, branch } => checkout::checkout(root, pr, head, branch),
        Request::PrMerge { pr, method } => {
            let repo = target::verify(root, &pr, true)?;
            let resource = format!("pulls/{}/merge", pr.number);
            let value = repo.send(
                root,
                "PUT",
                &resource,
                json!({"sha":pr.oid, "merge_method":method}),
            )?;
            if value["merged"] != true {
                return Err(REJECTED);
            }
            Ok(Response::Done)
        }
        _ => Err(BAD_INPUT),
    }
}

#[cfg(test)]
mod tests;

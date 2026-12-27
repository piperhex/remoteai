//! Editor history uses the repository that actually owns the file (including nested checkouts).
use super::{changes, commit_files, history, query, validate_path, GitError, Response, Result};
use crate::codex_gui::git::{output, repository, tool::file_actions};
use crate::codex_gui::platform::execution_path;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
};
use url::Url;

const NO_REVISION: &str = "client.gitTimeline.noRevision";
const NEW_LINES: &str = "client.gitTimeline.newLines";
const MAX_SELECTION_FILE: u64 = 8 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Range {
    start: usize,
    end: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct HistoryRequest {
    path: String,
    range: Option<Range>,
    skip: usize,
    head: Option<String>,
    revision: Option<String>,
    #[serde(default)]
    baseline: bool,
    #[serde(default)]
    page_offset: usize,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct RevisionRequest {
    path: String,
    commit: String,
    head: Option<String>,
    #[serde(default)]
    previous: bool,
}

struct File {
    root: PathBuf,
    path: String,
    head: String,
}

fn relative(base: &Path, target: &Path) -> Result<String> {
    let child = target.strip_prefix(base).map_err(|_| GitError::File)?;
    let value = child.to_str().ok_or(GitError::File)?.replace('\\', "/");
    validate_path(&value)?;
    Ok(value)
}

fn target(root: &Path, path: &str, expected: Option<&str>) -> Result<File> {
    if path.len() > 4096
        || path.contains('\0')
        || Path::new(path)
            .components()
            .any(|c| c == std::path::Component::ParentDir)
    {
        return Err(GitError::File);
    }
    // Reject absolute paths outside the selected repository before touching the filesystem, including
    // network and device paths. Use the same spelling for canonical Windows paths as the editor.
    let local = if Path::new(path).is_absolute() {
        relative(
            Path::new(&execution_path(root)),
            Path::new(&execution_path(Path::new(path))),
        )?
    } else {
        validate_path(path)?;
        path.to_owned()
    };
    file_actions::validate_file(root, &local)?;
    let full_path = root.join(&local);
    let meta = fs::symlink_metadata(&full_path).map_err(|_| GitError::File)?;
    if !meta.is_file() || meta.file_type().is_symlink() {
        return Err(GitError::File);
    }
    let canonical = full_path.canonicalize().map_err(|_| GitError::File)?;
    if !canonical.starts_with(root) {
        return Err(GitError::File);
    }
    let parent = canonical.parent().ok_or(GitError::File)?;
    let owner = repository(parent)?;
    if !owner.starts_with(root) {
        return Err(GitError::File);
    }
    let relative = relative(&owner, &canonical)?;
    let head = changes::head(&owner).ok_or(GitError::Timeline(NO_REVISION))?;
    if expected.is_some_and(|expected| expected != head) {
        return Err(GitError::Changed);
    }
    Ok(File {
        root: owner,
        path: relative,
        head,
    })
}

fn section(token: &str) -> Option<(usize, usize)> {
    let (start, count) = token.split_once(',').unwrap_or((token, "1"));
    Some((start.parse().ok()?, count.parse().ok()?))
}

/// Shift saved editor coordinates to HEAD. Reject new or replaced lines instead of attributing them
/// to an unrelated old line at the same offset. Removed spans use Git's "after previous line" anchor.
fn original_range(diff: &str, selected: Range) -> Result<Range> {
    let mut shift = 0isize;
    for line in diff.lines().filter(|line| line.starts_with("@@ -")) {
        let mut parts = line.split_ascii_whitespace().skip(1);
        let (_, old) = parts
            .next()
            .and_then(|s| s.strip_prefix('-'))
            .and_then(section)
            .ok_or(GitError::File)?;
        let (position, new) = parts
            .next()
            .and_then(|s| s.strip_prefix('+'))
            .and_then(section)
            .ok_or(GitError::File)?;
        let start = position + usize::from(new == 0);
        if selected.end < start {
            break;
        }
        if selected.start < start + new {
            return Err(GitError::Timeline(NEW_LINES));
        }
        shift += old as isize - new as isize;
    }
    let shifted = |value: usize| value.checked_add_signed(shift).ok_or(GitError::File);
    Ok(Range {
        start: shifted(selected.start)?,
        end: shifted(selected.end)?,
    })
}

fn selected_lines(
    file: &File,
    mut range: Range,
    revision: Option<&str>,
    offset: usize,
) -> Result<Range> {
    let path = file.root.join(&file.path);
    let metadata = fs::metadata(&path).map_err(|_| GitError::File)?;
    if range.start == 0
        || range.end < range.start
        || range.end > 10_000_000
        || metadata.len() > MAX_SELECTION_FILE
    {
        return Err(GitError::Timeline(NEW_LINES));
    }
    let bytes = fs::read(path).map_err(|_| GitError::File)?;
    let text = std::str::from_utf8(&bytes).map_err(|_| GitError::ConflictUnsupported)?;
    if revision.is_some_and(|rev| rev != format!("{:x}", Sha256::digest(&bytes))) {
        return Err(GitError::Changed);
    }
    let prefix = text.get(..offset).ok_or(GitError::File)?;
    let preceding = prefix.bytes().filter(|byte| *byte == b'\n').count();
    range.start += preceding;
    range.end += preceding;
    if range.end > text.lines().count() {
        return Err(GitError::Timeline(NEW_LINES));
    }
    let diff = history::read_diff(
        &file.root,
        &[
            "diff",
            "--unified=0",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            &file.head,
            "--",
            &file.path,
        ],
    )?;
    if diff.truncated {
        return Err(GitError::Timeline(NEW_LINES));
    }
    original_range(&diff.text, range)
}

fn remote_link(file: &File, range: Option<&Range>) -> Option<String> {
    let remote = output(&file.root, &["remote", "get-url", "origin"]).ok()?;
    let address = if let Some(scp) = remote.strip_prefix("git@") {
        let (host, path) = scp.split_once(':')?;
        format!("https://{host}/{path}")
    } else {
        remote
    };
    let url = Url::parse(&address).ok()?;
    let (host, route) = match url.host_str()? {
        "github.com" => ("github.com", "blob"),
        "gitlab.com" => ("gitlab.com", "-/blob"),
        "bitbucket.org" => ("bitbucket.org", "src"),
        _ => return None,
    };
    let project = url.path().trim_matches('/').trim_end_matches(".git");
    if project.split('/').count() < 2
        || !project
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-._/".contains(&b))
    {
        return None;
    }
    let mut link = Url::parse(&format!("https://{host}/{project}/{route}/{}/", file.head)).ok()?;
    link.path_segments_mut()
        .ok()?
        .pop_if_empty()
        .extend(file.path.split('/'));
    if let Some(range) = range {
        let suffix = if host == "bitbucket.org" {
            format!("lines-{}:{}", range.start, range.end)
        } else if range.start == range.end {
            format!("L{}", range.start)
        } else if host == "gitlab.com" {
            format!("L{}-{}", range.start, range.end)
        } else {
            format!("L{}-L{}", range.start, range.end)
        };
        link.set_fragment(Some(&suffix));
    }
    Some(link.into())
}

pub(super) fn log(root: &Path, input: HistoryRequest) -> Result<Response> {
    if input.skip > 1_000_000 {
        return Err(GitError::File);
    }
    let file = target(root, &input.path, input.head.as_deref())?;
    // The gutter needs only the exact HEAD bytes, not a potentially expensive history walk.
    if input.baseline {
        let blob = format!("{}:{}", file.head, file.path);
        let result = history::bounded(
            &file.root,
            &["cat-file", "blob", &blob],
            history::DIFF_BYTES,
        );
        let baseline = result.ok().and_then(|(bytes, truncated)| {
            if truncated || bytes.contains(&0) {
                return None;
            }
            String::from_utf8(bytes).ok()
        });
        return Ok(Response::FileHistory {
            history: history::History {
                commits: vec![],
                has_more: false,
            },
            head: file.head,
            link: None,
            baseline,
        });
    }
    let range = input
        .range
        .map(|range| selected_lines(&file, range, input.revision.as_deref(), input.page_offset))
        .transpose()?;
    let skip = format!("--skip={}", input.skip);
    let count = format!("--max-count={}", history::PAGE_SIZE + 1);
    let mut args = vec![
        "log",
        "--no-show-signature",
        "--no-patch",
        "-z",
        query::FORMAT,
        &skip,
        &count,
    ];
    let lines;
    if let Some(range) = &range {
        lines = format!("{},{}:{}", range.start, range.end, file.path);
        args.extend(["-L", &lines, &file.head]);
    } else {
        args.extend(["--follow", "--find-renames", &file.head, "--", &file.path]);
    }
    let history = query::page(&file.root, &args)?;
    let link = remote_link(&file, range.as_ref());
    Ok(Response::FileHistory {
        history,
        head: file.head,
        link,
        baseline: None,
    })
}

/// Follow the rename chain from the file open in the editor. Do not let a caller supply the
/// historical object path separately, even when the original name no longer exists on disk.
fn locate(file: &File, input: &RevisionRequest) -> Result<(String, String)> {
    commit_files::validate_commit(&input.commit)?;
    let args = [
        "log",
        "--follow",
        "--find-renames",
        "--no-show-signature",
        "--format=%x00%H",
        "-z",
        "--name-status",
        &file.head,
        "--",
        &file.path,
    ];
    let (bytes, truncated) = history::bounded(&file.root, &args, 4 * history::HISTORY_BYTES)?;
    let text = std::str::from_utf8(&bytes).map_err(|_| GitError::File)?;
    let mut previous = false;
    let mut name = file.path.as_str();
    for entry in text.trim_matches('\0').split("\0\0") {
        let mut fields = entry.split('\0');
        let Some(hash) = fields.next() else {
            break;
        };
        let Some(status) = fields.next().map(str::trim) else {
            continue;
        };
        let Some(source) = fields.next() else {
            continue;
        };
        let renamed = status.starts_with(['R', 'C']);
        let current = if renamed {
            fields.next().ok_or(GitError::File)?
        } else {
            source
        };
        if current != name {
            continue;
        }
        if previous || (hash == input.commit && !input.previous) {
            commit_files::validate_commit(hash)?;
            validate_path(current)?;
            return Ok((hash.to_owned(), current.to_owned()));
        }
        previous = hash == input.commit;
        if renamed {
            name = source;
        }
    }
    Err(GitError::Timeline(if truncated {
        "client.gitTimeline.resultTooLarge"
    } else {
        NO_REVISION
    }))
}

pub(super) fn revision(root: &Path, input: RevisionRequest) -> Result<Response> {
    let file = target(root, &input.path, input.head.as_deref())?;
    let (hash, path) = locate(&file, &input)?;
    let commit = query::one(&file.root, &hash)?;
    let output = format!("{hash}:{path}");
    let (bytes, truncated) = history::bounded(
        &file.root,
        &["cat-file", "blob", &output],
        history::DIFF_BYTES,
    )?;
    if bytes.contains(&0) {
        return Err(GitError::ConflictUnsupported);
    }
    let text = String::from_utf8_lossy(&bytes).into_owned();
    let diff = history::diff(&file.root, &path, Some(&hash))?;
    Ok(Response::RevisionFile {
        commit,
        path,
        text,
        truncated,
        diff,
    })
}

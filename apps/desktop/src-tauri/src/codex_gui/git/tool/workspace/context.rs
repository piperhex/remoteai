//! Read the matching result of a single-file diff without switching the working tree.
//! Callers identify a reviewed file, never an arbitrary Git object or patch.
use super::super::staging;
use super::{commit_files, history, saves, validate_path, GitError, Response, Result, LARGE};
use crate::codex_gui::git::blame;
use serde::Deserialize;
use std::path::Path;

const MAX_TEXT: u64 = 4 * 1024 * 1024;
const UNAVAILABLE: GitError = GitError::Staging("client.gitStaging.sourceUnavailable");

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Target {
    Revision { path: String, commit: String },
    Saved { path: String, id: String },
    Staging(staging::Reviewed),
    Working { path: String, version: String },
}

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Side {
    Left,
    Right,
}

enum Origin {
    Commit(String),
    Snapshot(String),
    New,
    Absent,
    Unknown,
}

struct Source {
    path: String,
    origin: Origin,
    text: String,
}

fn committed(root: &Path, path: String, commit: String, side: Side) -> Result<Source> {
    validate_path(&path)?;
    let file = commit_files::read(root, &commit)?
        .into_iter()
        .find(|file| file.path == path)
        .ok_or(GitError::File)?;
    if (side == Side::Left && file.status == "A") || (side == Side::Right && file.status == "D") {
        return Ok(Source {
            path,
            origin: Origin::Absent,
            text: String::new(),
        });
    }
    let (path, commit) = match side {
        Side::Left => (file.original_path.unwrap_or(path), format!("{commit}^1")),
        Side::Right => (path, commit),
    };
    let object = format!("{commit}:{path}");
    let (bytes, truncated) = history::bounded(root, &["cat-file", "blob", &object], MAX_TEXT)?;
    if truncated {
        return Err(LARGE);
    }
    let text = String::from_utf8(bytes).map_err(|_| UNAVAILABLE)?;
    Ok(Source {
        path,
        origin: Origin::Commit(commit),
        text,
    })
}

fn saved(root: &Path, path: String, id: &str, side: Side) -> Result<Source> {
    validate_path(&path)?;
    let (patch, base) = saves::selected_patch(root, id, std::slice::from_ref(&path))?;
    let text = staging::context_text(root, &patch, side == Side::Left)?;
    let origin = if patch
        .lines()
        .nth(1)
        .is_some_and(|line| line.starts_with("new file mode "))
    {
        Origin::New
    } else {
        // Older shelves only recorded a patch. Today's HEAD might have unrelated authors.
        base.map_or(Origin::Unknown, Origin::Snapshot)
    };
    Ok(Source { path, origin, text })
}

fn source(root: &Path, target: Target, side: Side) -> Result<Source> {
    let (patch, base) = match target {
        Target::Revision { path, commit } => return committed(root, path, commit, side),
        Target::Saved { id, path } => return saved(root, path, &id, side),
        Target::Staging(reviewed) => staging::reviewed_patch(root, reviewed)?,
        Target::Working { path, version } => {
            validate_path(&path)?;
            let (diff, base) = history::working_diff(root, &path, Some(&version))?;
            if diff.truncated {
                return Err(LARGE);
            }
            (diff.text, base)
        }
    };
    let text = staging::context_text(root, &patch, side == Side::Left)?;
    let origin = base.commit.map_or(Origin::New, Origin::Snapshot);
    Ok(Source {
        path: base.path,
        origin,
        text,
    })
}

fn line_count(text: &str) -> Result<usize> {
    if text.as_bytes().contains(&0) {
        return Err(UNAVAILABLE);
    }
    let lines = text.lines().count();
    if text.len() as u64 > MAX_TEXT || lines > 100_000 {
        return Err(LARGE);
    }
    Ok(lines)
}

pub(super) fn read(root: &Path, target: Target, preview: bool) -> Result<Response> {
    let Source { origin, text, .. } = source(root, target, Side::Right)?;
    // A deleted revision has no result file. Keep the existing diffContext contract.
    if matches!(origin, Origin::Absent) {
        return Err(GitError::File);
    }
    let lines = line_count(&text)?;
    // Initial layout needs the file length for the last fold, not a multi-megabyte transfer.
    let text = (!preview || text.len() <= 32 * 1024).then_some(text);
    Ok(Response::DiffContext { lines, text })
}

/// Resolve the same immutable side as the viewer. Never feed a client-supplied path or patch to blame.
pub(super) fn blame(root: &Path, target: Target, side: Side) -> Result<Response> {
    let snapshot = source(root, target, side)?;
    let lines = line_count(&snapshot.text)?;
    let path = Path::new(&snapshot.path);
    let annotations = match snapshot.origin {
        Origin::Commit(hash) => blame::read(root, path, blame::Source::Commit(&hash), None),
        Origin::Snapshot(hash) => {
            blame::annotate(root, path, Some(&hash), snapshot.text.as_bytes())
        }
        Origin::New | Origin::Absent => Ok(blame::Annotations::uncommitted(lines)),
        Origin::Unknown => return Err(UNAVAILABLE),
    }
    .map_err(|_| GitError::Workspace("client.gitBlame.unavailable"))?;
    if annotations
        .ranges
        .iter()
        .map(|range| range.count)
        .sum::<usize>()
        != lines
    {
        return Err(GitError::Changed);
    }
    Ok(Response::DiffBlame { annotations })
}

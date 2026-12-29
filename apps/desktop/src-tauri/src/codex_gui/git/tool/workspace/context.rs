//! Read the matching result of a single-file diff without switching the working tree.
//! Callers identify a reviewed file, never an arbitrary Git object or patch.
use super::super::staging;
use super::{commit_files, history, saves, validate_path, GitError, Response, Result, LARGE};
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

fn committed(root: &Path, path: &str, commit: &str) -> Result<String> {
    validate_path(path)?;
    let files = commit_files::read(root, commit)?;
    if !files
        .iter()
        .any(|file| file.path == path && file.status != "D")
    {
        return Err(GitError::File);
    }
    let object = format!("{commit}:{path}");
    let (bytes, truncated) = history::bounded(root, &["cat-file", "blob", &object], MAX_TEXT)?;
    if truncated {
        return Err(LARGE);
    }
    if bytes.contains(&0) {
        return Err(UNAVAILABLE);
    }
    String::from_utf8(bytes).map_err(|_| UNAVAILABLE)
}

fn result_text(root: &Path, target: Target) -> Result<String> {
    let patch = match target {
        Target::Revision { path, commit } => return committed(root, &path, &commit),
        Target::Saved { id, path } => {
            validate_path(&path)?;
            saves::selected_patch(root, &id, &[path])?
        }
        Target::Staging(reviewed) => return staging::context(root, reviewed),
        Target::Working { path, version } => {
            validate_path(&path)?;
            let diff = history::working_diff(root, &path, Some(&version))?;
            if diff.truncated {
                return Err(LARGE);
            }
            diff.text
        }
    };
    staging::context_text(root, &patch)
}

pub(super) fn read(root: &Path, target: Target, preview: bool) -> Result<Response> {
    let text = result_text(root, target)?;
    if text.len() as u64 > MAX_TEXT {
        return Err(LARGE);
    }
    // Initial layout needs the file length for the last fold, not a multi-megabyte transfer.
    let lines = text.lines().count();
    if lines > 100_000 {
        return Err(LARGE);
    }
    let text = (!preview || text.len() <= 32 * 1024).then_some(text);
    Ok(Response::DiffContext { lines, text })
}

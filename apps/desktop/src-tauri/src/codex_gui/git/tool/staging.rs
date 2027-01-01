//! Exact, optimistic index and working-tree edits. No client-supplied patches reach Git.
use super::{
    changes, commit, file_actions, history, validate_path, GitError, Result, SelectedFile,
};
use serde::{Deserialize, Serialize};
use std::path::Path;

mod checks;
mod index;
mod lines;
mod patch;
pub(super) use patch::context_text;
mod selected;
mod source;
#[cfg(test)]
mod tests;

#[derive(Clone, Copy, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Scope {
    Staged,
    Unstaged,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Part {
    digest: String,
    lines: Vec<usize>,
}

#[derive(Deserialize)]
pub(crate) struct FilePart {
    path: String,
    scope: Scope,
    #[serde(flatten)]
    part: Part,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub(crate) struct Selection {
    parts: Vec<FilePart>,
    amend: bool,
    author: Option<String>,
    sign_off: bool,
    sign: bool,
    generated_gitlinks: Vec<GeneratedGitlink>,
}

/// Only a just-committed child may replace a staged parent link. Never infer that intent from MM.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GeneratedGitlink {
    path: String,
    index: String,
    head: String,
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum Request {
    Diff {
        head: Option<String>,
        file: SelectedFile,
        scope: Scope,
        #[serde(default)]
        ignore_whitespace: bool,
    },
    Source {
        head: Option<String>,
        file: SelectedFile,
    },
    Save {
        head: Option<String>,
        file: SelectedFile,
        text: String,
        revision: String,
    },
    Stage {
        head: Option<String>,
        files: Vec<SelectedFile>,
        part: Option<Part>,
    },
    Unstage {
        head: Option<String>,
        files: Vec<SelectedFile>,
        part: Option<Part>,
    },
    Discard {
        head: Option<String>,
        file: SelectedFile,
        part: Part,
    },
    Options,
    Preview {
        head: Option<String>,
        files: Vec<SelectedFile>,
        selection: Selection,
    },
    Commit {
        head: Option<String>,
        #[serde(deserialize_with = "Option::deserialize")]
        branch: Option<String>,
        files: Vec<SelectedFile>,
        message: String,
        selection: Selection,
    },
}

impl Request {
    pub(super) fn is_read(&self) -> bool {
        // Preview builds a private index and takes index.lock to keep external Git writers out.
        matches!(
            self,
            Self::Diff { .. } | Self::Source { .. } | Self::Options
        )
    }

    pub(super) fn changes_worktree(&self) -> bool {
        matches!(self, Self::Discard { .. } | Self::Save { .. })
    }
}

#[derive(Serialize)]
pub(crate) struct SavedFile {
    revision: String,
    version: String,
}

#[derive(Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum Response {
    Done {
        #[serde(skip_serializing_if = "Option::is_none")]
        saved: Option<SavedFile>,
    },
    Diff {
        text: String,
        digest: String,
        truncated: bool,
        can_split: bool,
        can_edit: bool,
    },
    Source {
        text: String,
        revision: String,
        read_only: bool,
    },
    Commit {
        hash: String,
    },
    Options {
        messages: Vec<String>,
        template: String,
        author: String,
        signed: bool,
    },
    Preview {
        text: String,
        truncated: bool,
        warnings: Vec<checks::Warning>,
    },
}

fn current(root: &Path, head: Option<&str>) -> Result<changes::Changes> {
    let state = changes::read(root)?;
    if state.head.as_deref() != head {
        return Err(GitError::Changed);
    }
    if state.integration.is_some() || state.files.iter().any(|item| item.conflict) {
        return Err(GitError::Conflict);
    }
    Ok(state)
}

fn file_at<'a>(state: &'a changes::Changes, file: &SelectedFile) -> Result<&'a changes::Change> {
    state
        .files
        .iter()
        .find(|item| item.path == file.path && item.version == file.version)
        .ok_or(GitError::Changed)
}

/// Identifies a patch that was already reviewed in the staging dialog.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Reviewed {
    head: Option<String>,
    file: SelectedFile,
    scope: Scope,
    digest: String,
    #[serde(default)]
    ignore_whitespace: bool,
}

/// The patch and its history anchor come from the same validated status, including staged renames.
pub(super) fn reviewed_patch(
    root: &Path,
    reviewed: Reviewed,
) -> Result<(String, changes::DiffBase)> {
    let state = current(root, reviewed.head.as_deref())?;
    let file = file_at(&state, &reviewed.file)?;
    let text = patch::reviewed_text(root, file, &reviewed)?;
    Ok((text, file.diff_base(state.head.as_deref())))
}

fn checked_paths(state: &changes::Changes, files: &[SelectedFile]) -> Result<Vec<String>> {
    let paths = commit::selected_paths(state, files)?;
    let chosen: std::collections::HashSet<_> = files.iter().map(|file| &file.path).collect();
    if chosen.len() != files.len() {
        return Err(GitError::Selection);
    }
    let touched: std::collections::HashSet<_> = paths.iter().collect();
    let mut seen = std::collections::HashSet::new();
    for change in state.files.iter().filter(|f| touched.contains(&f.path)) {
        // A staged deletion and an untracked recreation can both refer to the same path.
        if !chosen.contains(&change.path) || !seen.insert(&change.path) {
            return Err(GitError::Changed);
        }
    }
    Ok(paths)
}

pub(super) fn export_patch(
    root: &Path,
    head: &str,
    files: &[SelectedFile],
    options: &Selection,
    limit: u64,
) -> Result<Vec<u8>> {
    selected::Prepared::build(root, Some(head), files, options)?.export_patch(root, limit)
}

pub(super) fn message_diff(
    root: &Path,
    head: Option<&str>,
    files: &[SelectedFile],
    selection: &Selection,
) -> Result<(Vec<u8>, bool)> {
    selected::Prepared::build(root, head, files, selection)?
        .diff(root, super::message_context::MAX_DIFF_BYTES)
}

pub(super) fn commit_index_links(
    root: &Path,
    files: &[SelectedFile],
    state: &changes::Changes,
    message: &str,
) -> Result<String> {
    let selection = Selection::default();
    let prepared = selected::Prepared::build(root, state.head.as_deref(), files, &selection)?;
    match prepared.commit(root, &selection, (message, state.branch.as_deref()))? {
        Response::Commit { hash } => Ok(hash),
        _ => Err(GitError::Commit),
    }
}

pub(super) fn execute(root: &Path, request: Request) -> Result<Response> {
    match request {
        Request::Options => checks::options(root),
        Request::Diff {
            head,
            file,
            scope,
            ignore_whitespace,
        } => {
            let state = current(root, head.as_deref())?;
            patch::read(root, file_at(&state, &file)?, scope, ignore_whitespace)
        }
        Request::Source { head, file } => {
            let state = current(root, head.as_deref())?;
            source::read(root, file_at(&state, &file)?)
        }
        Request::Save {
            head,
            file,
            text,
            revision,
        } => {
            let state = current(root, head.as_deref())?;
            if file.version.starts_with("edit:") {
                file_actions::validate_file(root, &file.path)?;
                if file.version != state.editor_version(root, &file.path, &revision) {
                    return Err(GitError::Changed);
                }
            } else if file_at(&state, &file)?.submodule {
                return Err(GitError::File);
            }
            let revision = source::save(root, &file.path, text, revision)?;
            let version = state.editor_version(root, &file.path, &revision);
            Ok(Response::Done {
                saved: Some(SavedFile { revision, version }),
            })
        }
        Request::Stage { head, files, part } => {
            index::change(root, head.as_deref(), &files, index::Edit::Stage(part))
        }
        Request::Unstage { head, files, part } => {
            index::change(root, head.as_deref(), &files, index::Edit::Unstage(part))
        }
        Request::Discard { head, file, part } => {
            index::change(root, head.as_deref(), &[file], index::Edit::Discard(part))
        }
        Request::Preview {
            head,
            files,
            selection,
        } => selected::Prepared::build(root, head.as_deref(), &files, &selection)?
            .preview(root, &selection),
        Request::Commit {
            head,
            branch,
            files,
            message,
            selection,
        } => selected::Prepared::build(root, head.as_deref(), &files, &selection)?.commit(
            root,
            &selection,
            (&message, branch.as_deref()),
        ),
    }
}

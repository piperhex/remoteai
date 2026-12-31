//! Bounded history reads and confirmed operations on the selected repository only.
use super::{changes, commit_files, history, revision, validate_path, GitError, Result};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[cfg(test)]
mod file_tests;
mod files;
mod mutations;
mod query;
mod resolution;
#[cfg(test)]
mod resolution_tests;
#[cfg(test)]
mod tests;

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum Request {
    Search {
        filters: query::Filters,
        skip: usize,
    },
    Resolve {
        target: String,
    },
    Unpicked {
        branch: String,
    },
    Details {
        commit: String,
    },
    Compare(query::Compare),
    FileHistory(files::HistoryRequest),
    RevisionFile(files::RevisionRequest),
    Plan {
        commit: String,
    },
    Apply(mutations::Edit),
    Conflicts {
        path: Option<String>,
    },
    AcceptSide {
        path: String,
        version: String,
        side: resolution::Side,
    },
    Reopen {
        path: String,
        version: String,
    },
    Integration {
        mode: resolution::Control,
        version: String,
    },
}

impl Request {
    pub(super) fn is_read(&self) -> bool {
        matches!(
            self,
            Self::Search { .. }
                | Self::Resolve { .. }
                | Self::Unpicked { .. }
                | Self::Details { .. }
                | Self::Compare(_)
                | Self::FileHistory(_)
                | Self::RevisionFile(_)
                | Self::Plan { .. }
                | Self::Conflicts { .. }
        )
    }

    pub(super) fn changes_worktree(&self) -> bool {
        !self.is_read()
    }
}

#[derive(Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum Response {
    History {
        history: history::History,
    },
    Resolved {
        commit: history::Commit,
    },
    Unpicked {
        hashes: Vec<String>,
    },
    Details {
        details: query::Details,
    },
    Diff {
        diff: history::Diff,
    },
    FileHistory {
        history: history::History,
        head: String,
        link: Option<String>,
        baseline: Option<String>,
    },
    RevisionFile {
        commit: history::Commit,
        path: String,
        text: String,
        truncated: bool,
        diff: history::Diff,
    },
    Plan {
        commits: Vec<history::Commit>,
    },
    Conflicts {
        state: resolution::State,
    },
    Done {
        backup: Option<String>,
    },
}

pub(super) fn execute(root: &Path, request: Request) -> Result<Response> {
    match request {
        Request::Search { filters, skip } => Ok(Response::History {
            history: query::search(root, filters, skip)?,
        }),
        Request::Resolve { target } => {
            let mut commit = query::one(root, &query::resolve(root, &target)?)?;
            query::mark_current_branch(root, std::slice::from_mut(&mut commit))?;
            Ok(Response::Resolved { commit })
        }
        Request::Unpicked { branch } => Ok(Response::Unpicked {
            hashes: query::unpicked(root, &branch)?,
        }),
        Request::Details { commit } => Ok(Response::Details {
            details: query::details(root, &commit)?,
        }),
        Request::Compare(input) => Ok(Response::Diff {
            diff: query::compare(root, input)?,
        }),
        Request::FileHistory(input) => files::log(root, input),
        Request::RevisionFile(input) => files::revision(root, input),
        Request::Plan { commit } => Ok(Response::Plan {
            commits: mutations::plan(root, &commit)?,
        }),
        Request::Apply(input) => Ok(Response::Done {
            backup: mutations::execute(root, input)?,
        }),
        Request::Conflicts { path } => Ok(Response::Conflicts {
            state: resolution::inspect(root, path.as_deref())?,
        }),
        Request::AcceptSide {
            path,
            version,
            side,
        } => {
            resolution::update(root, &path, &version, Some(side))?;
            Ok(Response::Done { backup: None })
        }
        Request::Reopen { path, version } => {
            resolution::update(root, &path, &version, None)?;
            Ok(Response::Done { backup: None })
        }
        Request::Integration { mode, version } => {
            resolution::control(root, &version, mode)?;
            Ok(Response::Done { backup: None })
        }
    }
}

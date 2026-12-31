//! Remote repository tools share the desktop mutation guard and run entirely off the UI thread.
use super::{
    access::{self, Access},
    directory, repository, GitError, GitState, Result,
};
use serde::{Deserialize, Serialize};
use std::{path::Path, sync::RwLock};
use tauri::{AppHandle, Manager, State};

#[cfg(test)]
mod action_tests;
mod actions;
mod branches;
pub(super) use actions::fetch;
pub(super) use branches::{current as current_branch, list as list_branches, Branch};
mod changes;
mod commit;
mod commit_files;
#[cfg(test)]
mod commit_files_tests;
#[cfg(test)]
mod conflict_tests;
mod conflicts;
mod file_actions;
#[cfg(test)]
mod file_actions_tests;
mod file_activity;
#[cfg(test)]
mod file_activity_tests;
mod history;
mod integration;
#[cfg(test)]
mod large_changes_tests;
mod message;
mod message_context;
#[cfg(test)]
mod message_tests;
mod message_transport;
pub(crate) mod patch;
#[cfg(test)]
mod patch_tests;
#[cfg(test)]
mod performance_tests;
pub(super) mod repositories;
pub(in crate::codex_gui) use repositories::read as workspace_repositories;
#[cfg(test)]
mod repository_tests;
mod review;
mod revision;
#[cfg(test)]
mod revision_tests;
mod settings;
mod staging;
mod sync;
pub(crate) use sync::project::answer_ssh_prompt;
pub(super) use sync::project::ProjectJobs;
#[cfg(test)]
mod tests;
mod timeline;
mod update;
mod update_backup;
#[cfg(test)]
mod update_backup_tests;
#[cfg(test)]
mod update_tests;
mod workspace;
pub(super) use workspace::{worktree_entries, WorktreeEntry};

pub(super) fn require_checkout_ready(root: &Path) -> Result<()> {
    if update_backup::read(root)?.is_some() {
        return Err(GitError::UpdatePending);
    }
    commit::require_idle(root)
}

#[derive(Deserialize)]
#[serde(
    tag = "operation",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum Request {
    Staging {
        cwd: String,
        request: staging::Request,
    },
    Sync {
        cwd: String,
        request: sync::Request,
    },
    Timeline {
        cwd: String,
        request: timeline::Request,
    },
    Workspace {
        cwd: String,
        request: workspace::Request,
    },
    Settings {
        auto_message: Option<bool>,
    },
    GenerateMessage {
        #[serde(flatten)]
        request: message::Request,
    },
    Review {
        cwd: String,
        #[serde(flatten)]
        request: review::Action,
    },
    Repository {
        cwd: String,
        #[serde(default)]
        include_children: bool,
    },
    Action {
        cwd: String,
        #[serde(flatten)]
        request: actions::ActionRequest,
    },
    Revision {
        cwd: String,
        #[serde(flatten)]
        request: revision::Request,
    },
    Changes {
        cwd: String,
    },
    Diff {
        cwd: String,
        path: String,
        commit: Option<String>,
        scope: Option<history::ReviewScope>,
    },
    History {
        cwd: String,
        skip: usize,
    },
    CommitFiles {
        cwd: String,
        commit: String,
    },
    Commit {
        cwd: String,
        head: Option<String>,
        message: String,
        files: Vec<SelectedFile>,
    },
    FileAction {
        cwd: String,
        head: Option<String>,
        action: file_actions::Action,
        files: Vec<SelectedFile>,
    },
    Conflict {
        cwd: String,
        path: String,
    },
    ResolveConflict {
        cwd: String,
        #[serde(flatten)]
        request: conflicts::Resolution,
    },
    ContinueIntegration {
        cwd: String,
        version: String,
    },
}

impl Request {
    fn guarded(
        self,
        lock: &RwLock<access::Checkouts>,
        operation: impl FnOnce(Self) -> Result<Response>,
    ) -> Result<Response> {
        let cwd = self.cwd().map(str::to_owned);
        access::with_guard(lock, self.access(), cwd.as_deref(), |active| {
            if let (Some(checkouts), Self::Workspace { cwd, request }) = (active, &self) {
                request.check_destination(checkouts, cwd)?;
            }
            operation(self)
        })
    }

    fn cwd(&self) -> Option<&str> {
        match self {
            Self::Settings { .. } => None,
            Self::GenerateMessage { request } => Some(&request.cwd),
            Self::Sync { cwd, .. }
            | Self::Workspace { cwd, .. }
            | Self::Staging { cwd, .. }
            | Self::Timeline { cwd, .. }
            | Self::Review { cwd, .. }
            | Self::Changes { cwd }
            | Self::Repository { cwd, .. }
            | Self::Action { cwd, .. }
            | Self::Revision { cwd, .. }
            | Self::Diff { cwd, .. }
            | Self::History { cwd, .. }
            | Self::CommitFiles { cwd, .. }
            | Self::Commit { cwd, .. }
            | Self::Conflict { cwd, .. }
            | Self::ResolveConflict { cwd, .. }
            | Self::ContinueIntegration { cwd, .. }
            | Self::FileAction { cwd, .. } => Some(cwd),
        }
    }

    pub(super) fn access(&self) -> Access {
        let classify = |read| if read { Access::Read } else { Access::Write };
        match self {
            Self::Staging { request, .. } => classify(request.is_read()),
            Self::Sync { request, .. } if request.is_clone() => Access::Checkout,
            Self::Sync { request, .. } => classify(request.is_read()),
            Self::Timeline { request, .. } => classify(request.is_read()),
            Self::Workspace { request, .. } => request.access(),
            Self::Repository { .. }
            | Self::Changes { .. }
            | Self::Diff { .. }
            | Self::History { .. }
            | Self::CommitFiles { .. }
            | Self::Conflict { .. } => Access::Read,
            // Preserve the network-only GitHub path: it never held the local mutation guard.
            Self::Review {
                request: review::Action::PullRequest | review::Action::CreatePullRequest { .. },
                ..
            } => Access::Unlocked,
            Self::GenerateMessage { .. }
            | Self::Settings { .. }
            | Self::Review { .. }
            | Self::Action { .. }
            | Self::Revision { .. }
            | Self::Commit { .. }
            | Self::FileAction { .. }
            | Self::ResolveConflict { .. }
            | Self::ContinueIntegration { .. } => Access::Write,
        }
    }

    fn workspace_change(&self) -> Option<&str> {
        match self {
            Self::Review { cwd, request } if request.changes_worktree() => Some(cwd),
            Self::Staging { cwd, request } if request.changes_worktree() => Some(cwd),
            Self::Sync { cwd, request } if request.changes_worktree() => Some(cwd),
            Self::Timeline { cwd, request } if request.changes_worktree() => Some(cwd),
            Self::Workspace { cwd, request } if request.changes_worktree() => Some(cwd),
            Self::Workspace { request, .. } => request.linked_checkout(),
            Self::Action { cwd, request } if request.changes_worktree() => Some(cwd),
            Self::Revision { cwd, .. }
            | Self::ResolveConflict { cwd, .. }
            | Self::ContinueIntegration { cwd, .. } => Some(cwd),
            _ => None,
        }
    }
}

#[derive(Deserialize)]
pub(crate) struct SelectedFile {
    path: String,
    version: String,
}

#[derive(Serialize)]
#[serde(untagged)]
pub(crate) enum Response {
    Staging(staging::Response),
    Sync(sync::Response),
    Timeline(timeline::Response),
    Workspace(workspace::Response),
    Settings(settings::Settings),
    Message { message: String },
    Review(review::Response),
    Repository(branches::Repository),
    Done(()),
    Changes(changes::Changes),
    Diff(history::Diff),
    History(history::History),
    CommitFiles(Vec<commit_files::CommitFile>),
    Commit { hash: String },
    Conflict(conflicts::Conflict),
}

fn execute(request: Request) -> Result<Response> {
    if let Request::Sync { cwd, request } = request {
        return sync::execute(&directory(&cwd)?, request).map(Response::Sync);
    }
    let cwd = request.cwd().ok_or(GitError::Operation)?;
    let root = repository(&directory(cwd)?)?;
    match request {
        Request::Workspace { request, .. } => {
            workspace::execute(&root, request).map(Response::Workspace)
        }
        Request::Staging { request, .. } => staging::execute(&root, request).map(Response::Staging),
        Request::Timeline { request, .. } => {
            timeline::execute(&root, request).map(Response::Timeline)
        }
        Request::Sync { .. }
        | Request::Review { .. }
        | Request::GenerateMessage { .. }
        | Request::Settings { .. } => Err(GitError::Operation),
        Request::Repository {
            include_children, ..
        } => {
            let mut value = branches::read(&root)?;
            if include_children {
                value.repositories = Some(repositories::read(&root)?);
            }
            Ok(Response::Repository(value))
        }
        Request::Conflict { path, .. } => conflicts::read(&root, &path).map(Response::Conflict),
        Request::ResolveConflict { request, .. } => {
            conflicts::resolve(&root, request).map(Response::Done)
        }
        Request::ContinueIntegration { version, .. } => {
            integration::resume(&root, &version).map(Response::Done)
        }
        Request::Action { request, .. } => actions::execute(&root, &request).map(Response::Done),
        Request::Revision { request, .. } => revision::execute(&root, &request).map(Response::Done),
        Request::Changes { .. } => changes::read(&root).map(Response::Changes),
        Request::Diff {
            path,
            commit,
            scope,
            ..
        } => match (commit, scope) {
            (None, Some(scope)) => history::workspace_diff(&root, &path, scope),
            (commit, None) => history::diff(&root, &path, commit.as_deref()),
            _ => Err(GitError::File),
        }
        .map(Response::Diff),
        Request::History { skip, .. } => history::read(&root, skip).map(Response::History),
        Request::CommitFiles { commit, .. } => {
            commit_files::read(&root, &commit).map(Response::CommitFiles)
        }
        Request::Commit {
            head,
            message,
            files,
            ..
        } => commit::create(&root, head.as_deref(), &message, &files)
            .map(|hash| Response::Commit { hash }),
        Request::FileAction {
            head,
            action,
            files,
            ..
        } => file_actions::execute(&root, head.as_deref(), action, &files).map(Response::Done),
    }
}

#[cfg(test)]
pub(in crate::codex_gui) fn test_request(input: serde_json::Value) -> serde_json::Value {
    let request = serde_json::from_value(input).unwrap();
    serde_json::to_value(execute(request).unwrap()).unwrap()
}

pub(super) fn validate_path(path: &str) -> Result<()> {
    if path.is_empty()
        || path.contains(['\0', '\\'])
        || Path::new(path).is_absolute()
        || path.split('/').any(|part| {
            part.is_empty()
                || part == ".."
                || part == "."
                || part.eq_ignore_ascii_case(".git")
                || part.contains(':')
        })
    {
        return Err(GitError::File);
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn codex_gui_git_tool(
    app: AppHandle,
    state: State<'_, GitState>,
    request: Request,
) -> std::result::Result<Response, String> {
    if let Request::GenerateMessage { request } = request {
        return message::generate(app, state.0.clone(), request)
            .await
            .map(|message| Response::Message { message })
            .map_err(|error| error.to_string());
    }
    let workspace = match request.workspace_change() {
        Some(cwd) => Some(super::workspace_change(&app, cwd.to_owned()).await?),
        None => None,
    };
    let guard = state.0.clone();
    let jobs = state.1.clone();
    let activity = app.state::<crate::codex_gui::GuiState>().workspaces.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // Progress and cancellation must remain reachable while a checkout owns a reservation.
        let request = match request {
            Request::Sync { cwd, request } if request.is_project() => {
                return request
                    .project(cwd, jobs, activity, guard)
                    .map(Response::Sync);
            }
            request => request,
        };
        let mut reservation = workspace;
        request.guarded(&guard, |request| {
            let _files = file_activity::reserve(&request, &activity)?;
            match request {
                Request::Settings { auto_message } => {
                    let data = app.path().app_data_dir().map_err(|_| GitError::Settings)?;
                    settings::access(&data, auto_message).map(Response::Settings)
                }
                Request::Review { cwd, request } => {
                    let data = app
                        .path()
                        .app_data_dir()
                        .map_err(|_| GitError::ReviewStorage)?;
                    review::execute(&cwd, &data, request, reservation.take()).map(Response::Review)
                }
                request => execute(request),
            }
        })
    })
    .await
    .map_err(|_| GitError::Operation.to_string())?
    .map_err(|error| error.to_string())
}

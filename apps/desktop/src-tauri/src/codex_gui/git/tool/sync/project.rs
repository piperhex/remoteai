//! The project computer owns network operations and credentials. Viewers receive
//! short-lived, unguessable handles, progress and filtered repository metadata.
use super::{GitError, Operation, Request, Response, Result};
use crate::codex_gui::{
    git::access::{self, Access},
    workspace_activity::{WorkspaceActivity, WorkspaceKey},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, RwLock,
    },
    time::{Duration, Instant},
};
use tokio::sync::watch;
use uuid::Uuid;

mod auth;
mod checkout;
mod command;
#[cfg(test)]
mod concurrency_tests;
mod device;
mod hosting;
mod ssh;
#[cfg(test)]
mod tests;

pub(in crate::codex_gui::git::tool) use auth::use_saved;
pub(crate) use ssh::answer_ssh_prompt;

const EXPIRED: GitError = GitError::Sync("client.gitProject.expired");
const CANCELLED: GitError = GitError::Sync("client.gitProject.cancelled");
const INVALID: GitError = GitError::Sync("client.gitSync.invalidUrl");
const AUTH: GitError = GitError::Sync("client.gitProject.authFailed");
const TIMEOUT: GitError = GitError::Sync("client.gitProject.timeout");
const MAX_RUNNING: usize = 4;
const KEEP_RESULT: Duration = Duration::from_secs(120);
const KEEP_ACCOUNT: Duration = Duration::from_secs(30 * 60);

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(super) enum Task {
    Init {
        branch: String,
    },
    Clone {
        connection: auth::Connection,
        depth: Option<u32>,
        recursive: bool,
        remember: bool,
    },
    Test {
        connection: auth::Connection,
        save_for: Option<String>,
    },
    Forget {
        url: String,
        remote: String,
    },
    Login {
        provider: hosting::Provider,
        server: String,
        token: String,
    },
    GithubDevice,
    More {
        session: String,
    },
    Logout {
        session: String,
    },
}

#[derive(Clone, Copy, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Phase {
    #[default]
    Starting,
    Receiving,
    Resolving,
    Checkout,
    Submodules,
}

#[derive(Clone, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum Reply {
    Started {
        job: String,
    },
    Running {
        phase: Phase,
        #[serde(skip_serializing_if = "Option::is_none")]
        percent: Option<u8>,
        #[serde(skip_serializing_if = "Option::is_none")]
        code: Option<String>,
    },
    Created {
        cwd: String,
        save_failed: bool,
        partial: bool,
    },
    Trust {
        fingerprint: String,
    },
    Verified,
    Repositories {
        username: String,
        session: String,
        items: Vec<hosting::Repository>,
        more: bool,
    },
    Failed {
        message: String,
    },
}

struct Job {
    cancelled: AtomicBool,
    updated: watch::Sender<(Instant, Reply)>,
}

impl Default for Job {
    fn default() -> Self {
        Self {
            cancelled: AtomicBool::new(false),
            updated: watch::Sender::new((
                Instant::now(),
                Reply::Running {
                    phase: Phase::Starting,
                    percent: None,
                    code: None,
                },
            )),
        }
    }
}

impl Job {
    fn check(&self) -> Result<()> {
        if self.cancelled.load(Ordering::Acquire) {
            Err(CANCELLED)
        } else {
            Ok(())
        }
    }

    fn progress(&self, phase: Phase, percent: Option<u8>, code: Option<String>) {
        self.set(Reply::Running {
            phase,
            percent,
            code,
        });
    }

    fn set(&self, value: Reply) {
        // Retain the last state even if the worker wins the race with the first subscriber.
        self.updated.send_replace((Instant::now(), value));
    }

    fn pending(&self) -> bool {
        matches!(self.updated.borrow().1, Reply::Running { .. })
    }
}

#[derive(Default)]
pub(in crate::codex_gui::git) struct ProjectJobs {
    active: Mutex<HashMap<String, Arc<Job>>>,
    accounts: Mutex<HashMap<String, hosting::Account>>,
}

struct Host {
    jobs: Arc<ProjectJobs>,
    activity: Arc<WorkspaceActivity>,
    guard: Arc<RwLock<access::Checkouts>>,
}

impl Request {
    pub(in crate::codex_gui::git::tool) fn project(
        self,
        cwd: String,
        jobs: Arc<ProjectJobs>,
        activity: Arc<WorkspaceActivity>,
        guard: Arc<RwLock<access::Checkouts>>,
    ) -> Result<Response> {
        let reply = match self.action {
            Operation::StartProject { task } => Host {
                jobs,
                activity,
                guard,
            }
            .start(cwd, *task)?,
            Operation::ProjectStatus { job } => jobs.status(&job, false)?,
            Operation::CancelProject { job } => jobs.status(&job, true)?,
            _ => return Err(GitError::Operation),
        };
        Ok(Response::Project { reply })
    }
}

impl ProjectJobs {
    fn lookup(&self, id: &str) -> Result<Arc<Job>> {
        self.active
            .lock()
            .map_err(|_| GitError::Operation)?
            .get(id)
            .cloned()
            .ok_or(EXPIRED)
    }

    fn status(&self, id: &str, cancel: bool) -> Result<Reply> {
        let job = self.lookup(id)?;
        if cancel {
            job.cancelled.store(true, Ordering::Release);
        }
        let updated = job.updated.borrow();
        Self::snapshot(&updated)
    }

    fn snapshot(updated: &(Instant, Reply)) -> Result<Reply> {
        if updated.0.elapsed() > KEEP_RESULT && !matches!(updated.1, Reply::Running { .. }) {
            return Err(EXPIRED);
        }
        Ok(updated.1.clone())
    }

    pub(in crate::codex_gui::git) async fn watch(
        &self,
        id: &str,
        mut send: impl FnMut(&serde_json::Value) -> bool,
    ) {
        let mut updates = self.lookup(id).map(|job| job.updated.subscribe());
        let mut previous = None;
        loop {
            // Mark the exact snapshot as seen before releasing the lock. A concurrent
            // completion then wakes changed(), including during delivery of the first frame.
            let reply = match &mut updates {
                Ok(rx) => Self::snapshot(&rx.borrow_and_update()).unwrap_or_else(failed),
                Err(_) => failed(EXPIRED),
            };
            let running = matches!(reply, Reply::Running { .. });
            let data = serde_json::json!(Response::Project { reply });
            if previous.as_ref() != Some(&data) && !send(&data) {
                return;
            }
            let Ok(rx) = &mut updates else { return };
            if !running || rx.changed().await.is_err() {
                return;
            }
            previous = Some(data);
        }
    }

    fn register(&self, id: &str, job: Arc<Job>) -> Result<()> {
        let mut entries = self.active.lock().map_err(|_| GitError::Operation)?;
        entries.retain(|_, job| {
            let (updated, reply) = &*job.updated.borrow();
            matches!(reply, Reply::Running { .. }) || updated.elapsed() < KEEP_RESULT
        });
        if entries.len() >= 128
            || entries.values().filter(|job| job.pending()).count() >= MAX_RUNNING
        {
            return Err(GitError::Locked);
        }
        entries.insert(id.to_owned(), job);
        Ok(())
    }
}

impl Host {
    fn start(self, cwd: String, task: Task) -> Result<Reply> {
        let id = Uuid::new_v4().to_string();
        let job = Arc::new(Job::default());
        self.jobs.register(&id, job.clone())?;
        tauri::async_runtime::spawn(async move {
            let worker = job.clone();
            let result =
                tauri::async_runtime::spawn_blocking(move || self.run(&cwd, task, &worker))
                    .await
                    .unwrap_or(Err(GitError::Operation));
            job.set(result.unwrap_or_else(failed));
        });
        Ok(Reply::Started { job: id })
    }

    fn run(&self, cwd: &str, task: Task, job: &Job) -> Result<Reply> {
        job.check()?;
        match task {
            Task::Test {
                connection,
                save_for,
            } => self.test(cwd, connection, save_for, job),
            Task::Forget { url, remote } => {
                access::with_guard(&self.guard, Access::Write, Some(cwd), |_| {
                    auth::forget(cwd, &remote, &url)
                })
            }
            Task::Init { .. } | Task::Clone { .. } => self.create(cwd, task, job),
            task => self.jobs.hosting(task, job),
        }
    }

    fn create(&self, cwd: &str, task: Task, job: &Job) -> Result<Reply> {
        let mut target = checkout::Target::prepare(cwd, &task, &self.guard)?;
        job.check()?;
        target.create_dir()?;
        let key = WorkspaceKey::resolve(&target.path.to_string_lossy())
            .map_err(GitError::WorkspaceActivity)?;
        let _change = tauri::async_runtime::block_on(self.activity.change(key))
            .map_err(GitError::WorkspaceActivity)?;
        job.check()?;
        target.checkout(task, &self.jobs, job)
    }
}

/// Only localization keys can leave the worker. Never forward underlying errors.
fn failed(error: GitError) -> Reply {
    let message = match error {
        GitError::Sync(key) => key,
        GitError::Branch => "client.errorsCodexGui.invalidBranchNameChooseAnotherName",
        GitError::Directory => "client.gitProject.directoryError",
        GitError::Unavailable => "client.git.unableToRunGitCheckThatGitIsInstalled",
        GitError::Locked | GitError::WorkspaceActivity(_) => {
            "client.git.gitIsBusyPleaseTryAgainShortly"
        }
        GitError::Changed | GitError::Repository => {
            "client.git.filesOrBranchesHaveChangedRefreshAndSelectTheFiles"
        }
        _ => "client.errors.theOperationFailedPleaseTryAgain",
    };
    Reply::Failed {
        message: message.to_owned(),
    }
}

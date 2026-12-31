//! Explicit, versioned Git workflows. The existing action API remains available to older hosts.
use super::super::{output, repository, run, validate_branch};
use super::{
    actions, branches, changes, commit, commit_files, history, revision, update, GitError, Result,
};
use serde::{Deserialize, Serialize};
use std::path::Path;

mod compare;
#[cfg(test)]
mod guard_tests;
mod mapping;
pub(super) mod network;
pub(super) mod project;
pub(super) use mapping::configured as mapped_repositories;
mod refs;
mod remotes;
#[cfg(test)]
mod tests;
mod transfer;

#[derive(Deserialize)]
pub(crate) struct Request {
    snapshot: Option<Snapshot>,
    #[serde(flatten)]
    action: Operation,
}

#[derive(Deserialize)]
struct Snapshot {
    head: Option<String>,
    branch: Option<String>,
}

#[derive(Deserialize)]
struct Destination {
    remote: String,
    version: String,
    target: String,
    expected: Option<String>,
    source: Option<Source>,
}

#[derive(Deserialize)]
struct Source {
    branch: String,
    id: String,
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Operation {
    StartProject {
        task: Box<project::Task>,
    },
    ProjectStatus {
        job: String,
    },
    CancelProject {
        job: String,
    },
    Inspect,
    Scan,
    Init {
        branch: String,
    },
    Clone {
        url: String,
        depth: Option<u32>,
        recursive: Option<bool>,
    },
    Compare {
        from: String,
        to: Option<String>,
        path: Option<String>,
    },
    Preview {
        destination: Destination,
        incoming: bool,
        skip: usize,
    },
    CheckPush {
        destination: Destination,
    },
    Push {
        destination: Destination,
        set_upstream: bool,
    },
    Pull {
        destination: Destination,
        method: actions::Strategy,
        update: bool,
    },
    Fetch {
        remote: String,
        version: String,
        full: Option<bool>,
    },
    CreateBranch {
        branch: String,
        from: String,
        checkout: bool,
    },
    RenameBranch {
        branch: String,
        id: String,
        name: String,
    },
    SwitchBranch {
        reference: String,
        id: String,
    },
    Integrate {
        reference: String,
        id: String,
        method: actions::Strategy,
    },
    DeleteBranch {
        branch: String,
        id: String,
    },
    CreateTag {
        tag: String,
        from: String,
        message: Option<String>,
    },
    DeleteTag {
        tag: String,
        id: String,
    },
    Restore {
        reference: String,
        id: String,
    },
    PushTag {
        tag: String,
        id: String,
        remote: String,
        version: String,
    },
    AddRemote {
        name: String,
        url: String,
    },
    EditRemote {
        remote: String,
        version: String,
        url: String,
    },
    RemoveRemote {
        remote: String,
        version: String,
    },
    MapRepository {
        path: String,
        include: bool,
    },
}

#[derive(Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum Response {
    Project {
        reply: project::Reply,
    },
    Repository {
        repository: Box<Repository>,
    },
    Candidates {
        paths: Vec<String>,
        limited: bool,
    },
    Preview {
        commits: Vec<Commit>,
        has_more: bool,
        total: usize,
        diverged: bool,
    },
    Files {
        files: Vec<commit_files::CommitFile>,
    },
    Diff {
        text: String,
        truncated: bool,
    },
    Done,
}

#[derive(Serialize)]
pub(crate) struct Commit {
    hash: String,
    author: String,
    date: String,
    subject: String,
}

#[derive(Serialize)]
pub(crate) struct Repository {
    root: String,
    head: Option<String>,
    branch: Option<String>,
    upstream: Option<Upstream>,
    shallow: bool,
    dirty: bool,
    refs: Vec<refs::Reference>,
    remotes: Vec<remotes::Remote>,
    mappings: Vec<String>,
}

#[derive(Serialize)]
struct Upstream {
    remote: String,
    target: String,
}

impl Request {
    pub(super) fn is_clone(&self) -> bool {
        matches!(self.action, Operation::Clone { .. })
    }

    pub(super) fn is_project(&self) -> bool {
        matches!(
            self.action,
            Operation::StartProject { .. }
                | Operation::ProjectStatus { .. }
                | Operation::CancelProject { .. }
        )
    }

    pub(super) fn is_read(&self) -> bool {
        matches!(
            self.action,
            Operation::Inspect
                | Operation::Scan
                | Operation::Preview { .. }
                | Operation::CheckPush { .. }
                | Operation::Compare { .. }
        )
    }

    pub(super) fn changes_worktree(&self) -> bool {
        matches!(
            self.action,
            Operation::SwitchBranch { .. }
                | Operation::Pull { .. }
                | Operation::Integrate { .. }
                | Operation::CreateBranch { checkout: true, .. }
                | Operation::Init { .. }
                | Operation::Clone { .. }
                | Operation::RenameBranch { .. }
        )
    }
}

impl Snapshot {
    fn check(&self, root: &Path) -> Result<()> {
        let branch = branches::current(root);
        if self.branch != branch || self.head != changes::head(root) {
            return Err(GitError::Changed);
        }
        Ok(())
    }

    fn require_branch(&self) -> Result<&str> {
        self.branch
            .as_deref()
            .ok_or(GitError::Sync("client.gitSync.needBranch"))
    }
}

fn inspect(root: &Path) -> Result<Response> {
    let state = changes::read(root)?;
    let upstream = branches::upstream(root).ok().map(|upstream| Upstream {
        remote: upstream.remote,
        target: upstream.source.trim_start_matches("refs/heads/").to_owned(),
    });
    Ok(Response::Repository {
        repository: Box::new(Repository {
            root: state.root,
            head: state.head,
            branch: state.branch,
            upstream,
            shallow: output(root, &["rev-parse", "--is-shallow-repository"])? == "true",
            dirty: !state.files.is_empty(),
            refs: refs::list(root)?,
            remotes: remotes::list(root)?,
            mappings: mapping::configured(root)?,
        }),
    })
}

pub(super) fn execute(cwd: &Path, request: Request) -> Result<Response> {
    match &request.action {
        Operation::Init { branch } => return remotes::init(cwd, branch),
        Operation::Clone {
            url,
            depth,
            recursive,
        } => {
            return remotes::clone_into(cwd, url, *depth, recursive.unwrap_or(false));
        }
        _ => {}
    }
    let root = repository(cwd)?;
    match request.action {
        Operation::Inspect => return inspect(&root),
        Operation::Scan => return mapping::scan(&root),
        Operation::Compare { from, to, path } => {
            return compare::files(&root, &from, to.as_deref(), path.as_deref());
        }
        _ => {}
    }
    let snapshot = request.snapshot.as_ref().ok_or(GitError::Changed)?;
    snapshot.check(&root)?;
    if let Operation::Preview {
        destination,
        incoming,
        skip,
    } = request.action
    {
        return compare::preview(&root, snapshot, &destination, incoming, skip);
    }
    if !matches!(request.action, Operation::Fetch { .. }) {
        commit::require_idle(&root)?;
        if super::update_backup::read(&root)?.is_some() {
            return Err(GitError::UpdatePending);
        }
    }
    dispatch(&root, snapshot, request.action)?;
    Ok(Response::Done)
}

fn dispatch(root: &Path, snapshot: &Snapshot, action: Operation) -> Result<()> {
    match action {
        Operation::CheckPush { destination } => transfer::check_push(root, snapshot, &destination),
        Operation::Push {
            destination,
            set_upstream,
        } => transfer::push(root, snapshot, &destination, set_upstream),
        Operation::Pull {
            destination,
            method,
            update,
        } => transfer::pull(root, snapshot, &destination, method, update),
        Operation::Fetch {
            remote,
            version,
            full,
        } => transfer::fetch(root, &remote, &version, full.unwrap_or(false)),
        Operation::PushTag {
            tag,
            id,
            remote,
            version,
        } => transfer::push_tag(root, &tag, &id, &remote, &version),
        Operation::AddRemote { name, url } => remotes::add(root, &name, &url),
        Operation::EditRemote {
            remote,
            version,
            url,
        } => remotes::edit(root, &remote, &version, &url),
        Operation::RemoveRemote { remote, version } => remotes::remove(root, &remote, &version),
        Operation::MapRepository { path, include } => mapping::change(root, &path, include),
        action => refs::execute(root, snapshot, action),
    }
}

fn apply(root: &Path, args: &[&str], error: &'static str) -> Result<()> {
    if actions::run(root, args)? {
        Ok(())
    } else {
        Err(GitError::Sync(error))
    }
}

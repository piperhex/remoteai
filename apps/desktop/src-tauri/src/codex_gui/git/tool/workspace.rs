//! Repository-scoped operations for the Git workspace. Changes never run on the WebView thread.
use super::super::{command, output, validate_branch};
use super::{
    actions, changes, commit, commit_files, file_actions, history, integration,
    review::validate_index, revision, update_backup, validate_path, Access, GitError, Result,
    SelectedFile,
};
use serde::{Deserialize, Serialize};
use std::path::Path;

mod context;
mod github;
mod groups;
mod patch;
mod saves;
mod snapshots;
#[cfg(test)]
mod tests;
mod trees;
pub(super) use saves::protect_apply as protect_stash;
pub(in crate::codex_gui::git) use trees::{entries as worktree_entries, Entry as WorktreeEntry};

const LINK_ERROR: GitError = GitError::Workspace("client.gitExtras.unsafePath");
const NO_DATA: GitError = GitError::Workspace("client.gitExtras.nothing");
const STALE: GitError = GitError::Workspace("client.gitExtras.stale");
const LARGE: GitError = GitError::Workspace("client.gitExtras.tooLarge");
const WRITE_ERROR: GitError = GitError::Workspace("client.gitExtras.writeFailed");

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum Request {
    Saves,
    Save {
        input: saves::Input,
        shelve: bool,
    },
    SavedFiles {
        id: String,
    },
    SavedDiff {
        id: String,
        path: String,
    },
    DiffContext {
        target: context::Target,
        #[serde(default)]
        preview: bool,
    },
    DiffBlame {
        target: context::Target,
        side: context::Side,
    },
    ApplySave {
        id: String,
        paths: Vec<String>,
        restore_index: bool,
        head: String,
    },
    ShelfEdit {
        id: String,
        name: Option<String>,
    },
    Patch {
        head: String,
        files: Vec<SelectedFile>,
        #[serde(default)]
        selection: super::staging::Selection,
    },
    PatchCheck {
        patch: String,
    },
    ApplyPatch {
        input: patch::Input,
    },
    Groups,
    SetGroups {
        version: String,
        groups: Vec<groups::Group>,
    },
    Ignore {
        file: SelectedFile,
        local: bool,
    },
    Trees,
    NewTree {
        branch: String,
        base: String,
        existing: bool,
    },
    ManageTree {
        path: String,
        head: String,
        operation: trees::Operation,
        name: Option<String>,
    },
    PruneTrees {
        paths: Vec<String>,
    },
    TreeFiles {
        pair: snapshots::Pair,
    },
    TreeDiff {
        pair: snapshots::Pair,
        path: String,
        version: String,
    },
    AcceptPreview {
        pair: snapshots::Pair,
        paths: Vec<String>,
        version: String,
    },
    AcceptFiles {
        pair: snapshots::Pair,
        paths: Vec<String>,
        version: String,
    },
    PullRequests {
        state: github::State,
        query: String,
        limit: usize,
    },
    #[serde(rename = "pullRequest")]
    PrDetails {
        number: u32,
    },
    PullDiff {
        pr: github::Target,
        path: String,
    },
    PrCreateTarget,
    NewPr {
        head: String,
        target: Box<github::Creation>,
        title: String,
        body: String,
        draft: bool,
        base: String,
    },
    PrReview {
        pr: github::Target,
        decision: github::Decision,
        body: String,
        line: Option<github::Line>,
    },
    PrCheckout {
        pr: github::Target,
        head: String,
        branch: Option<String>,
    },
    PrMerge {
        pr: github::Target,
        method: github::MergeStyle,
    },
}

impl Request {
    pub(super) fn access(&self) -> Access {
        match self {
            Self::PullRequests { .. }
            | Self::PrDetails { .. }
            | Self::PullDiff { .. }
            | Self::PrCreateTarget
            | Self::PrReview { .. }
            | Self::PrMerge { .. }
            | Self::NewPr { .. } => Access::Unlocked,
            Self::Saves
            | Self::SavedFiles { .. }
            | Self::SavedDiff { .. }
            | Self::DiffContext { .. }
            | Self::DiffBlame { .. }
            | Self::PatchCheck { .. }
            | Self::Groups
            | Self::Trees
            | Self::TreeFiles { .. }
            | Self::TreeDiff { .. }
            | Self::AcceptPreview { .. } => Access::Read,
            _ => Access::Write,
        }
    }

    pub(super) fn changes_worktree(&self) -> bool {
        matches!(
            self,
            Self::Save { .. }
                | Self::ApplySave { .. }
                | Self::ApplyPatch { .. }
                | Self::Ignore { local: false, .. }
                | Self::AcceptFiles { .. }
                | Self::PrCheckout { .. }
        )
    }

    // Moving or removing a linked checkout requires admission on that checkout, not its owner.
    pub(super) fn linked_checkout(&self) -> Option<&str> {
        if let Self::ManageTree {
            path,
            operation: trees::Operation::Move | trees::Operation::Remove,
            ..
        } = self
        {
            return Some(path);
        }
        None
    }

    pub(super) fn check_destination(
        &self,
        active: &super::access::Checkouts,
        cwd: &str,
    ) -> Result<()> {
        let name = match self {
            Self::NewTree { branch, .. } => branch.replace('/', "-"),
            Self::ManageTree {
                operation: trees::Operation::Move,
                name: Some(name),
                ..
            } => name.clone(),
            _ => return Ok(()),
        };
        let list = trees::entries(&super::directory(cwd)?)?;
        active.check_destination(&trees::target(&list, &name)?)
    }
}

#[derive(Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum Response {
    Saves {
        saves: Vec<saves::Entry>,
    },
    Files {
        files: Vec<commit_files::CommitFile>,
    },
    Diff {
        text: String,
        truncated: bool,
    },
    DiffContext {
        lines: usize,
        #[serde(skip_serializing_if = "Option::is_none")]
        text: Option<String>,
    },
    DiffBlame {
        #[serde(flatten)]
        annotations: crate::codex_gui::git::blame::Annotations,
    },
    Checked {
        paths: Vec<String>,
        version: String,
    },
    Groups {
        groups: Vec<groups::Group>,
        version: String,
    },
    Trees {
        trees: Vec<trees::Entry>,
    },
    TreeFiles {
        files: Vec<snapshots::Delta>,
        version: String,
    },
    PullRequests {
        prs: Vec<github::Summary>,
    },
    PullRequest {
        pr: Box<github::Details>,
    },
    PrCreateTarget {
        target: Box<github::Creation>,
    },
    Done,
}

pub(super) fn execute(root: &Path, request: Request) -> Result<Response> {
    if request.changes_worktree() {
        ensure_idle(root)?;
        validate_index(root)?;
    }
    match request {
        Request::Saves => saves::list(root),
        Request::Save { input, shelve } => saves::save(root, input, shelve),
        Request::SavedFiles { id } => saves::files(root, &id),
        Request::SavedDiff { id, path } => saves::diff(root, &id, &path),
        Request::DiffContext { target, preview } => context::read(root, target, preview),
        Request::DiffBlame { target, side } => {
            context::blame(root, target, side).map_err(|error| match error {
                GitError::Changed => GitError::Workspace("client.gitBlame.changed"),
                other => other,
            })
        }
        Request::ApplySave {
            id,
            paths,
            restore_index,
            head,
        } => saves::apply(root, &id, &paths, restore_index, &head),
        Request::ShelfEdit { id, name } => saves::edit(root, &id, name),
        Request::Patch {
            head,
            files,
            selection,
        } => {
            patch::selected(root, &head, &files)?;
            patch::preview(patch::text(super::staging::export_patch(
                root,
                &head,
                &files,
                &selection,
                patch::LIMIT,
            )?)?)
        }
        Request::PatchCheck { patch } => patch::check(root, &patch),
        Request::ApplyPatch { input } => patch::apply(root, input),
        Request::Groups => groups::read(root),
        Request::SetGroups { version, groups } => groups::write(root, &version, groups),
        Request::Ignore { file, local } => groups::ignore(root, file, local),
        Request::Trees => trees::list(root),
        Request::NewTree {
            branch,
            base,
            existing,
        } => trees::create(root, &branch, &base, existing),
        Request::ManageTree {
            path,
            head,
            operation,
            name,
        } => trees::manage(root, &path, &head, operation, name),
        Request::PruneTrees { paths } => trees::prune(root, paths),
        Request::TreeFiles { pair } => snapshots::files(root, &pair),
        Request::TreeDiff {
            pair,
            path,
            version,
        } => snapshots::diff(root, &pair, &path, &version),
        Request::AcceptPreview {
            pair,
            paths,
            version,
        } => snapshots::preview(root, &pair, &paths, &version),
        Request::AcceptFiles {
            pair,
            paths,
            version,
        } => snapshots::accept(root, &pair, &paths, &version),
        other => github::execute(root, other),
    }
}

fn ensure_idle(root: &Path) -> Result<()> {
    commit::require_idle(root)?;
    if update_backup::read(root)?.is_some() {
        return Err(GitError::UpdatePending);
    }
    Ok(())
}

fn check_head(root: &Path, head: &str) -> Result<()> {
    commit_files::validate_commit(head)?;
    if changes::head(root).as_deref() != Some(head) {
        return Err(STALE);
    }
    Ok(())
}

fn validate_name(text: &str) -> Result<()> {
    if text.trim().is_empty() || text.len() > 256 || text.chars().any(char::is_control) {
        return Err(GitError::Workspace("client.gitExtras.invalidName"));
    }
    Ok(())
}

fn run_change(root: &Path, args: &[&str]) -> Result<Response> {
    if !actions::run(root, args)? {
        return Err(WRITE_ERROR);
    }
    Ok(Response::Done)
}

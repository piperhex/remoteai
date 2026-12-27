use super::{
    actions, apply, commit, commit_files, network, output, refs, remotes, update, validate_branch,
    Destination, GitError, Result, Snapshot,
};
use std::path::Path;

const REF_CHANGED: &str = "client.gitSync.targetChanged";

impl Destination {
    pub(super) fn source<'a>(
        &'a self,
        root: &Path,
        snapshot: &'a Snapshot,
    ) -> Result<(&'a str, Option<&'a str>)> {
        if let Some(source) = &self.source {
            validate_branch(root, &source.branch)?;
            commit_files::validate_commit(&source.id)?;
            let reference = format!("refs/heads/{}", source.branch);
            if output(root, &["rev-parse", "--verify", &reference])
                .ok()
                .as_ref()
                != Some(&source.id)
            {
                return Err(GitError::Changed);
            }
            return Ok((&source.branch, Some(&source.id)));
        }
        Ok((snapshot.require_branch()?, snapshot.head.as_deref()))
    }

    pub(super) fn verify(&self, root: &Path) -> Result<String> {
        remotes::verify(root, &self.remote, &self.version)?;
        validate_branch(root, &self.target)?;
        if let Some(expected) = &self.expected {
            commit_files::validate_commit(expected)?;
        }
        let tracking = format!("refs/remotes/{}/{}", self.remote, self.target);
        let candidates = output(
            root,
            &[
                "for-each-ref",
                "--format=%(refname)%09%(objectname)%09%(symref)",
                "--",
                &tracking,
            ],
        )?;
        let mut actual = None;
        for record in candidates.lines() {
            let mut fields = record.split('\t');
            if fields.next() == Some(tracking.as_str()) {
                actual = fields.next();
                if fields.next().is_some_and(|symbolic| !symbolic.is_empty()) {
                    return Err(GitError::Branch);
                }
                break;
            }
        }
        if actual != self.expected.as_deref() {
            return Err(GitError::Sync(REF_CHANGED));
        }
        Ok(tracking)
    }

    fn branch_ref(&self) -> String {
        format!("refs/heads/{}", self.target)
    }
}

pub(super) fn check_push(
    root: &Path,
    snapshot: &Snapshot,
    destination: &Destination,
) -> Result<()> {
    let (branch, source) = destination.source(root, snapshot)?;
    validate_branch(root, branch)?;
    destination.verify(root)?;
    if let Some(expected) = destination.expected.as_deref() {
        let head = source.ok_or(GitError::Push)?;
        if !super::run(root, &["merge-base", "--is-ancestor", expected, head])?
            .status
            .success()
        {
            return Err(GitError::Sync("client.gitSync.needsPull"));
        }
    }
    network::confirm_tip(root, destination, true)?;
    // Remote access may have taken time. Reject any local movement before mutating.
    snapshot.check(root)?;
    destination.verify(root)?;
    commit::require_idle(root)
}

fn publish(root: &Path, remote: &str, object: &str, reference: &str) -> Result<()> {
    // Always pin the exact object. Never inherit mirror, automatic tags, recursive or force push.
    let mirror = format!("remote.{remote}.mirror=false");
    let refspec = format!("{object}:{reference}");
    network::run(
        root,
        &[
            "-c",
            &mirror,
            "push",
            "--no-force",
            "--no-follow-tags",
            "--recurse-submodules=no",
            "--",
            remote,
            &refspec,
        ],
        GitError::Push,
    )
}

pub(super) fn push(
    root: &Path,
    snapshot: &Snapshot,
    destination: &Destination,
    set_upstream: bool,
) -> Result<()> {
    check_push(root, snapshot, destination)?;
    let (branch, source) = destination.source(root, snapshot)?;
    let head = source.ok_or(GitError::Selection)?;
    publish(root, &destination.remote, head, &destination.branch_ref())?;
    if set_upstream {
        const FAILED: &str = "client.gitSync.pushedNoUpstream";
        snapshot.check(root).map_err(|_| GitError::Sync(FAILED))?;
        destination
            .source(root, snapshot)
            .map_err(|_| GitError::Sync(FAILED))?;
        remotes::verify(root, &destination.remote, &destination.version)
            .map_err(|_| GitError::Sync(FAILED))?;
        let tracking = format!("refs/remotes/{}/{}", destination.remote, destination.target);
        apply(
            root,
            &[
                "branch",
                &format!("--set-upstream-to={tracking}"),
                "--",
                branch,
            ],
            FAILED,
        )?;
    }
    Ok(())
}

pub(super) fn push_tag(
    root: &Path,
    tag: &str,
    id: &str,
    remote: &str,
    version: &str,
) -> Result<()> {
    remotes::verify(root, remote, version)?;
    let reference = refs::require_tag(root, tag, id)?;
    publish(root, remote, id, &reference)
}

pub(super) fn fetch(root: &Path, remote: &str, version: &str, full: bool) -> Result<()> {
    remotes::verify(root, remote, version)?;
    if full {
        let shallow = output(root, &["rev-parse", "--is-shallow-repository"])?;
        if shallow != "true" {
            return Err(GitError::Changed);
        }
        network::run(
            root,
            &[
                "fetch",
                "--no-recurse-submodules",
                "--unshallow",
                "--",
                remote,
            ],
            GitError::Sync("client.gitSync.fetchFailed"),
        )
    } else {
        network::run(
            root,
            &["fetch", "--no-recurse-submodules", "--", remote],
            GitError::Network,
        )
    }
}

pub(super) fn pull(
    root: &Path,
    snapshot: &Snapshot,
    destination: &Destination,
    method: actions::Strategy,
    all_remotes: bool,
) -> Result<()> {
    snapshot.require_branch()?;
    if destination.source.is_some() {
        return Err(GitError::Selection);
    }
    update::preflight(root)?;
    destination.verify(root)?;
    if all_remotes {
        network::run(
            root,
            &["fetch", "--all", "--no-recurse-submodules"],
            GitError::Network,
        )?;
    } else {
        network::run(
            root,
            &[
                "fetch",
                "--no-recurse-submodules",
                "--",
                &destination.remote,
            ],
            GitError::Network,
        )?;
    }
    snapshot.check(root)?;
    commit::require_idle(root)?;
    // If fetching discovered unreviewed commits, ask for review instead of integrating them.
    let tracking = destination.verify(root)?;
    let target = destination
        .expected
        .as_deref()
        .ok_or(GitError::Sync(REF_CHANGED))?;
    network::confirm_tip(root, destination, false)?;
    snapshot.check(root)?;
    commit::require_idle(root)?;
    refs::integrate(root, method, &tracking, target, all_remotes)
}

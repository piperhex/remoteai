use super::super::{actions, output, revision};
use super::{
    check_local,
    target::{verify, Repository},
    GitError, Response, Result, Target, STALE,
};
use std::path::Path;
use std::process::Stdio;

fn fetch_source(root: &Path, repo: &Repository) -> Result<String> {
    for name in output(root, &["remote"])?.lines() {
        if name.starts_with('-') || name.chars().any(char::is_control) {
            continue;
        }
        let url = output(root, &["remote", "get-url", "--", name])?;
        if Repository::from_remote(&url)
            .as_ref()
            .is_ok_and(|r| r == repo)
        {
            return Ok(name.to_owned());
        }
    }
    Ok(format!("{}.git", repo.web_url()))
}

/// Fetch into the object database only. A moving PR must not change the local checkout
/// until its freshly verified head is present and the original branch is still active.
pub(super) fn checkout(
    root: &Path,
    pr: Target,
    head: String,
    branch: Option<String>,
) -> Result<Response> {
    let repo = verify(root, &pr, true)?;
    check_local(root, &head, branch.as_deref())?;
    if revision::validate_commit(root, &pr.oid).is_err() {
        let remote = fetch_source(root, &repo)?;
        let reference = format!("refs/pull/{}/head", pr.number);
        let status = super::super::command(root)
            .args([
                "-c",
                "credential.interactive=false",
                "fetch",
                "--no-write-fetch-head",
                "--no-tags",
                "--no-recurse-submodules",
                "--",
                &remote,
                &reference,
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|_| GitError::Unavailable)?;
        if !status.success() {
            return Err(GitError::ReviewGithub);
        }
        revision::validate_commit(root, &pr.oid).map_err(|_| STALE)?;
    }
    verify(root, &pr, true)?;
    check_local(root, &head, branch.as_deref())?;
    if !actions::run(
        root,
        &["switch", "--detach", "--no-overwrite-ignore", &pr.oid],
    )? {
        return Err(GitError::RevisionCheckout);
    }
    super::check_head(root, &pr.oid)?;
    Ok(Response::Done)
}

use super::{
    actions, apply, changes, commit_files, history, output, revision, run, update, validate_branch,
    GitError, Operation, Result, Snapshot,
};
use serde::Serialize;
use std::path::Path;

const INVALID_TAG: &str = "client.gitSync.invalidTag";
const FAILED: &str = "client.gitSync.refFailed";

#[derive(Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Kind {
    Branch,
    Remote,
    Tag,
}

#[derive(Serialize)]
pub(super) struct Reference {
    pub(super) name: String,
    pub(super) r#ref: String,
    pub(super) id: String,
    commit: Option<String>,
    occupied: bool,
    kind: Kind,
}

fn parse(line: &str, current: Option<&str>) -> Option<Reference> {
    let parts: Vec<_> = line.split('\t').collect();
    if parts.len() != 8 || !parts[6].is_empty() {
        return None;
    }
    let (kind, name) = if let Some(name) = parts[0].strip_prefix("refs/heads/") {
        (Kind::Branch, name)
    } else if let Some(name) = parts[0].strip_prefix("refs/remotes/") {
        (Kind::Remote, name)
    } else {
        (Kind::Tag, parts[0].strip_prefix("refs/tags/")?)
    };
    let commit = if parts[2] == "commit" {
        Some(parts[1].to_owned())
    } else if parts[4] == "commit" {
        Some(parts[3].to_owned())
    } else {
        None
    };
    Some(Reference {
        name: name.to_owned(),
        r#ref: parts[0].to_owned(),
        id: parts[1].to_owned(),
        commit,
        occupied: !parts[5].is_empty() && current != Some(parts[0]),
        kind,
    })
}

pub(super) fn list(root: &Path) -> Result<Vec<Reference>> {
    let current = output(root, &["symbolic-ref", "--quiet", "HEAD"]).ok();
    let format = concat!(
        "--format=%(refname)%09%(objectname)%09%(objecttype)%09%(*objectname)%09",
        "%(*objecttype)%09%(worktreepath)%09%(symref)%09end"
    );
    let (bytes, truncated) = history::bounded(
        root,
        &[
            "for-each-ref",
            "--sort=refname",
            format,
            "refs/heads/",
            "refs/remotes/",
            "refs/tags/",
        ],
        2 * 1024 * 1024,
    )?;
    if truncated {
        return Err(GitError::TooManyFiles);
    }
    let text = String::from_utf8(bytes).map_err(|_| GitError::File)?;
    Ok(text
        .lines()
        .filter_map(|s| parse(s, current.as_deref()))
        .collect())
}

fn tag_ref(root: &Path, name: &str) -> Result<String> {
    let reference = format!("refs/tags/{name}");
    if name.is_empty()
        || name.len() > 200
        || name.starts_with('-')
        || !run(root, &["check-ref-format", &reference])?
            .status
            .success()
    {
        return Err(GitError::Sync(INVALID_TAG));
    }
    Ok(reference)
}

fn required(root: &Path, reference: &str, id: &str) -> Result<Reference> {
    commit_files::validate_commit(id)?;
    list(root)?
        .into_iter()
        .find(|item| item.r#ref == reference && item.id == id)
        .ok_or(GitError::Changed)
}

pub(super) fn require_tag(root: &Path, name: &str, id: &str) -> Result<String> {
    let reference = tag_ref(root, name)?;
    required(root, &reference, id)?;
    Ok(reference)
}

fn create_branch(root: &Path, branch: &str, from: &str, checkout: bool) -> Result<()> {
    revision::validate_commit(root, from)?;
    validate_branch(root, branch)?;
    if checkout {
        apply(
            root,
            &["switch", "--no-overwrite-ignore", "-c", branch, from],
            FAILED,
        )
    } else {
        apply(root, &["branch", "--", branch, from], FAILED)
    }
}

fn rename_branch(root: &Path, branch: &str, id: &str, name: &str) -> Result<()> {
    validate_branch(root, branch)?;
    validate_branch(root, name)?;
    if required(root, &format!("refs/heads/{branch}"), id)?.occupied {
        return Err(GitError::Checkout);
    }
    apply(root, &["branch", "-m", "--", branch, name], FAILED)
}

fn switch(root: &Path, reference: &str, id: &str) -> Result<()> {
    let item = required(root, reference, id)?;
    if item.kind == Kind::Tag {
        let sha = item.commit.ok_or(GitError::Sync(INVALID_TAG))?;
        apply(
            root,
            &["switch", "--detach", "--no-overwrite-ignore", &sha],
            FAILED,
        )
    } else {
        actions::switch(root, reference)
    }
}

fn delete_branch(root: &Path, snapshot: &Snapshot, branch: &str, id: &str) -> Result<()> {
    validate_branch(root, branch)?;
    let reference = format!("refs/heads/{branch}");
    let info = required(root, &reference, id)?;
    if info.occupied || snapshot.branch.as_deref() == Some(branch) {
        return Err(GitError::Checkout);
    }
    // Never use a force delete, even when a remote tracking branch happens to contain the tip.
    if !run(root, &["merge-base", "--is-ancestor", id, "HEAD"])?
        .status
        .success()
    {
        return Err(GitError::Sync("client.gitSync.unmerged"));
    }
    apply(
        root,
        &["branch", "-d", "--", branch],
        "client.gitSync.unmerged",
    )
}

fn create_tag(root: &Path, tag: &str, from: &str, message: Option<&str>) -> Result<()> {
    tag_ref(root, tag)?;
    revision::validate_commit(root, from)?;
    let mut args = vec!["tag"];
    if let Some(text) = message.filter(|m| !m.trim().is_empty()) {
        if text.len() > 4096 || text.contains('\0') {
            return Err(GitError::Selection);
        }
        args.extend(["-a", "-m", text]);
    }
    args.extend(["--", tag, from]);
    apply(root, &args, FAILED)
}

fn restore(root: &Path, reference: &str, id: &str) -> Result<()> {
    commit_files::validate_commit(id)?;
    if let Some(name) = reference.strip_prefix("refs/heads/") {
        validate_branch(root, name)?;
        revision::validate_commit(root, id)?;
        return apply(root, &["branch", "--", name, id], FAILED);
    }
    let tag = reference
        .strip_prefix("refs/tags/")
        .ok_or(GitError::Sync(INVALID_TAG))?;
    tag_ref(root, tag)?;
    if !matches!(
        output(root, &["cat-file", "-t", id])?.as_str(),
        "tag" | "commit"
    ) {
        return Err(GitError::Sync(INVALID_TAG));
    }
    // Preserve annotated tag objects. The expected zero OID refuses to overwrite a recreated tag.
    apply(
        root,
        &[
            "update-ref",
            "--no-deref",
            reference,
            id,
            &"0".repeat(id.len()),
        ],
        FAILED,
    )
}

pub(super) fn integrate(
    root: &Path,
    method: actions::Strategy,
    tracking: &str,
    target: &str,
    update: bool,
) -> Result<()> {
    if matches!(method, actions::Strategy::FfOnly)
        && changes::head(root).is_some()
        && !run(root, &["merge-base", "--is-ancestor", "HEAD", target])?
            .status
            .success()
        && !run(root, &["merge-base", "--is-ancestor", target, "HEAD"])?
            .status
            .success()
    {
        return Err(GitError::Sync("client.gitSync.notFastForward"));
    }
    let request = actions::ActionRequest::for_integration(method, update);
    update::execute(root, &request, tracking, target)
}

pub(super) fn execute(root: &Path, snapshot: &Snapshot, action: Operation) -> Result<()> {
    match action {
        Operation::CreateBranch {
            branch,
            from,
            checkout,
        } => create_branch(root, &branch, &from, checkout),
        Operation::RenameBranch { branch, id, name } => rename_branch(root, &branch, &id, &name),
        Operation::SwitchBranch { reference, id } => switch(root, &reference, &id),
        Operation::Integrate {
            reference,
            id,
            method,
        } => {
            snapshot.require_branch()?;
            let target = required(root, &reference, &id)?
                .commit
                .ok_or(GitError::Branch)?;
            integrate(root, method, &reference, &target, false)
        }
        Operation::DeleteBranch { branch, id } => delete_branch(root, snapshot, &branch, &id),
        Operation::CreateTag { tag, from, message } => {
            create_tag(root, &tag, &from, message.as_deref())
        }
        Operation::DeleteTag { tag, id } => {
            let reference = require_tag(root, &tag, &id)?;
            apply(
                root,
                &["update-ref", "--no-deref", "-d", &reference, &id],
                FAILED,
            )
        }
        Operation::Restore { reference, id } => restore(root, &reference, &id),
        _ => Err(GitError::Operation),
    }
}

//! Pin the local checkout, effective GitHub project and published branch before creating a PR.
use super::{
    changes, check_head, read, target::Repository, validate_branch, GitError, Response, Result,
    BAD_INPUT, STALE, UNCONFIRMED,
};
use crate::codex_gui::git::{
    output, run,
    tool::{branches, current_branch},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;

#[derive(Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Creation {
    head: String,
    branch: String,
    remote: Option<String>,
    source: String,
    source_repo: String,
    base: String,
    url: String,
}

pub(super) struct Form {
    pub(super) title: String,
    pub(super) body: String,
    pub(super) draft: bool,
    pub(super) base: String,
}

fn published_branch(
    root: &Path,
    branch: &str,
    base: &Repository,
) -> Result<(Option<String>, String, Repository)> {
    match branches::upstream(root) {
        Ok(upstream) => {
            let target = upstream
                .source
                .strip_prefix("refs/heads/")
                .ok_or(BAD_INPUT)?;
            validate_branch(root, target)?;
            let address = output(
                root,
                &[
                    "remote",
                    "get-url",
                    "--push",
                    "--all",
                    "--",
                    &upstream.remote,
                ],
            )?;
            if address.lines().count() != 1 {
                return Err(BAD_INPUT);
            }
            let source = Repository::from_remote(&address)?;
            if !source.same_host(base) {
                return Err(BAD_INPUT);
            }
            Ok((Some(upstream.remote), target.to_owned(), source))
        }
        Err(GitError::Upstream) => {
            // Fall back to same-name publishing only when no upstream was configured.
            let key = format!("branch.{branch}.remote");
            if run(root, &["config", "--get", &key])?.status.code() != Some(1) {
                return Err(STALE);
            }
            Ok((None, branch.to_owned(), base.clone()))
        }
        Err(error) => Err(error),
    }
}

pub(super) fn prepare(root: &Path) -> Result<Creation> {
    let head = changes::head(root).ok_or(GitError::ReviewDirty)?;
    let branch = current_branch(root).ok_or(GitError::Branch)?;
    validate_branch(root, &branch)?;
    let repo = read(root, &["repo", "view", "--json", "url,defaultBranchRef"])?;
    let url = repo["url"].as_str().ok_or(BAD_INPUT)?;
    let target = Repository::from_web(url)?;
    let base = repo["defaultBranchRef"]["name"].as_str().ok_or(BAD_INPUT)?;
    validate_branch(root, base)?;
    let (remote, source, source_repo) = published_branch(root, &branch, &target)?;
    check_head(root, &head)?;
    if current_branch(root).as_ref() != Some(&branch) {
        return Err(STALE);
    }
    Ok(Creation {
        head,
        branch,
        remote,
        source,
        source_repo: source_repo.slug,
        base: base.into(),
        url: url.into(),
    })
}

pub(super) fn payload(
    target: &Repository,
    source: &Repository,
    branch: &str,
    form: Form,
) -> Result<Value> {
    let cross = !source.slug.eq_ignore_ascii_case(&target.slug);
    let (owner, name) = source.slug.split_once('/').ok_or(BAD_INPUT)?;
    if !source.same_host(target) || (!cross && branch == form.base) {
        return Err(BAD_INPUT);
    }
    let head = if cross {
        format!("{owner}:{branch}")
    } else {
        branch.to_owned()
    };
    let mut data = json!({"head":head, "base":form.base, "title":form.title.trim(), "body":form.body, "draft":form.draft});
    if cross {
        data["head_repo"] = name.into();
    }
    Ok(data)
}

pub(super) fn create(
    root: &Path,
    head: String,
    reviewed: Creation,
    mut form: Form,
) -> Result<Response> {
    if form.title.trim().is_empty()
        || form.title.len() > 800
        || form.title.chars().any(char::is_control)
        || form.body.len() > 64_000
        || form.body.contains('\0')
    {
        return Err(BAD_INPUT);
    }
    let bound = prepare(root)?;
    if head != bound.head || bound != reviewed {
        return Err(STALE);
    }
    let target = Repository::from_web(&bound.url)?;
    let (_, _, source) = published_branch(root, &bound.branch, &target)?;
    if source.slug != bound.source_repo {
        return Err(STALE);
    }
    if form.base.trim().is_empty() {
        form.base.clone_from(&bound.base);
    }
    validate_branch(root, &form.base)?;
    let body = payload(&target, &source, &bound.source, form)?;
    let name = url::form_urlencoded::byte_serialize(bound.source.as_bytes()).collect::<String>();
    let tip = source.read(root, &format!("branches/{name}"))?;
    if tip["commit"]["sha"] != head || tip["name"] != bound.source {
        return Err(GitError::ReviewDirty);
    }
    // The remote check may have been slow. Revalidate the project and the actual checkout.
    if prepare(root)? != bound {
        return Err(STALE);
    }
    super::check_local(root, &head, Some(&bound.branch))?;
    let created = target.send(root, "POST", "pulls", body)?;
    if created["head"]["sha"] != head {
        return Err(UNCONFIRMED);
    }
    Ok(Response::Done)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::codex_gui::git::tool::tests::Repo;

    #[test]
    fn custom_upstream_and_fork_are_not_replaced_by_local_branch_name() {
        let repo = Repo::new(true);
        repo.git(&["remote", "add", "origin", "git@github.com:contrib/fork.git"]);
        repo.git(&["update-ref", "refs/remotes/origin/published/topic", "HEAD"]);
        repo.git(&["branch", "--set-upstream-to=origin/published/topic", "main"]);
        let target = Repository::from_web("https://github.com/team/original").unwrap();
        let (remote, branch, source) = published_branch(&repo.0, "main", &target).unwrap();
        assert_eq!(remote.as_deref(), Some("origin"));
        assert_eq!(branch, "published/topic");
        let data = payload(
            &target,
            &source,
            &branch,
            Form {
                title: "A pull request".into(),
                body: "".into(),
                draft: true,
                base: "main".into(),
            },
        )
        .unwrap();
        assert_eq!(data["head"], "contrib:published/topic");
        assert_eq!(data["head_repo"], "fork");
    }
}

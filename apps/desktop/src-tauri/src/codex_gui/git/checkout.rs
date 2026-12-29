//! The composer shows the local destination before a remote checkout. Recompute it under
//! the write guard so a stale menu can never reset a branch or change its upstream.
use super::{output, run, tool, validate_branch, GitError, Result};
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    path::Path,
};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RemoteBranch {
    pub name: String,
    pub reference: String,
    pub local_branch: String,
    pub occupied: bool,
    pub create: bool,
}

struct Locals<'a> {
    current: Option<&'a str>,
    names: HashSet<&'a str>,
    directories: HashSet<&'a str>,
    tracking: HashMap<&'a str, Vec<&'a tool::Branch>>,
}

impl<'a> Locals<'a> {
    fn new(branches: &'a [tool::Branch], current: Option<&'a str>) -> Self {
        let mut names = HashSet::new();
        let mut directories = HashSet::new();
        let mut tracking = HashMap::<_, Vec<_>>::new();
        for branch in branches.iter().filter(|item| !item.remote) {
            names.insert(branch.name.as_str());
            for (index, _) in branch.name.match_indices('/') {
                directories.insert(&branch.name[..index]);
            }
            if let Some(upstream) = branch.upstream.as_deref() {
                tracking.entry(upstream).or_default().push(branch);
            }
        }
        Self {
            current,
            names,
            directories,
            tracking,
        }
    }

    // Git cannot store both refs/heads/topic and refs/heads/topic/one.
    fn available(&self, name: &str) -> bool {
        !self.names.contains(name)
            && !self.directories.contains(name)
            && !name
                .match_indices('/')
                .any(|(index, _)| self.names.contains(&name[..index]))
    }

    fn available_name(&self, head: &str, remote: &str) -> String {
        if self.available(head) {
            return head.to_owned();
        }
        let base = format!("{head}-{remote}").replace('/', "-");
        let mut name = base.clone();
        let mut suffix = 2;
        while !self.available(&name) {
            name = format!("{base}-{suffix}");
            suffix += 1;
        }
        name
    }

    fn destination(&self, branch: &tool::Branch, remote: &str, head: &str) -> RemoteBranch {
        let existing = self
            .tracking
            .get(branch.r#ref.as_str())
            .and_then(|matches| {
                matches
                    .iter()
                    .find(|item| Some(item.name.as_str()) == self.current)
                    .or_else(|| matches.iter().find(|item| item.name == head))
                    .or_else(|| matches.iter().find(|item| !item.occupied))
                    .or_else(|| matches.first())
            });
        let local_branch = match existing {
            Some(local) => local.name.clone(),
            None => self.available_name(head, remote),
        };
        RemoteBranch {
            name: branch.name.clone(),
            reference: branch.r#ref.clone(),
            occupied: existing.is_some_and(|item| item.occupied),
            local_branch,
            create: existing.is_none(),
        }
    }
}

pub(super) fn choices(
    root: &Path,
    branches: &[tool::Branch],
    current: Option<&str>,
) -> Result<Option<Vec<RemoteBranch>>> {
    let remotes: Vec<_> = output(root, &["remote"])?
        .lines()
        .map(str::to_owned)
        .collect();
    if remotes.is_empty() {
        return Ok(None);
    }
    let locals = Locals::new(branches, current);
    let options = branches
        .iter()
        .filter_map(|branch| {
            let (remote, head) = branch.remote_head(&remotes)?;
            if head == "HEAD" {
                return None;
            }
            Some(locals.destination(branch, remote, head))
        })
        .collect();
    Ok(Some(options))
}

pub(super) fn switch_remote(root: &Path, reference: &str, local: &str) -> Result<()> {
    validate_branch(root, local)?;
    let current = tool::current_branch(root);
    let refs = tool::list_branches(root, current.as_deref(), true)?;
    let target = choices(root, &refs, current.as_deref())?
        .into_iter()
        .flatten()
        .find(|item| item.reference == reference && item.local_branch == local)
        .ok_or(GitError::Changed)?;
    if target.occupied {
        return Err(GitError::Checkout);
    }
    if !target.create {
        return super::switch(root, local, false);
    }
    tool::require_checkout_ready(root)?;
    let args = [
        "switch",
        "--no-overwrite-ignore",
        "--track",
        "-c",
        local,
        &target.reference,
    ];
    if !run(root, &args)?.status.success() {
        return Err(GitError::Checkout);
    }
    Ok(())
}

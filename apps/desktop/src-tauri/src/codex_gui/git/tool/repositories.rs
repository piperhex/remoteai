//! Discover indexed submodules and explicit mappings without scanning or initializing checkouts.
use super::super::{repository, run};
use super::{validate_path, GitError, Result};
use crate::codex_gui::platform::execution_path;
use serde::Serialize;
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
};

const MAX_REPOSITORIES: usize = 256;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Entry {
    pub root: String,
    pub path: String,
    pub available: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub independent: bool,
}

pub(super) fn paths(root: &Path) -> Result<BTreeSet<String>> {
    Ok(index_metadata(root)?.links.into_keys().collect())
}

#[derive(Default)]
pub(super) struct IndexMetadata {
    pub links: BTreeMap<String, Option<String>>,
    // Status may report a clean worktree for skip-worktree and assume-unchanged entries.
    pub unchecked: BTreeSet<String>,
}

/// Keep unmerged gitlinks discoverable without treating a conflict stage as a selected revision.
pub(super) fn index_metadata(root: &Path) -> Result<IndexMetadata> {
    let result = run(root, &["ls-files", "--stage", "-v", "-z"])?;
    if !result.status.success() {
        return Err(GitError::Repository);
    }
    let text = std::str::from_utf8(&result.stdout).map_err(|_| GitError::File)?;
    let mut index = IndexMetadata::default();
    for entry in text.split_terminator('\0') {
        let (tag, entry) = entry.split_once(' ').ok_or(GitError::File)?;
        if tag == "H" && !entry.starts_with("160000 ") {
            continue;
        }
        let (metadata, path) = entry.split_once('\t').ok_or(GitError::File)?;
        if tag != "H" {
            index.unchecked.insert(path.to_owned());
        }
        let Some(link) = metadata.strip_prefix("160000 ") else {
            continue;
        };
        validate_path(path)?;
        let (id, stage) = link.split_once(' ').ok_or(GitError::File)?;
        super::commit_files::validate_commit(id)?;
        index
            .links
            .insert(path.to_owned(), (stage == "0").then(|| id.to_owned()));
    }
    Ok(index)
}

/// A missing submodule directory must never resolve to its enclosing repository.
pub(in crate::codex_gui::git) fn contains(root: &Path, directory: &Path) -> Result<bool> {
    Ok(paths(root)?
        .iter()
        .chain(super::sync::mapped_repositories(root)?.iter())
        .any(|path| directory.starts_with(root.join(path))))
}

pub(super) fn initialized(root: &Path, path: &str) -> bool {
    let child = root.join(path);
    let Ok(canonical) = child.canonicalize() else {
        return false;
    };
    if !canonical.starts_with(root) || canonical == root || !child.join(".git").exists() {
        return false;
    }
    repository(&canonical).is_ok_and(|found| found == canonical)
}

pub(in crate::codex_gui) fn read(root: &Path) -> Result<Vec<Entry>> {
    let mut entries = vec![Entry {
        root: execution_path(root),
        path: String::new(),
        available: true,
        independent: false,
    }];
    let mut pending = vec![root.to_path_buf()];
    let mut visited = BTreeSet::from([root.to_path_buf()]);
    while let Some(parent) = pending.pop() {
        let submodules = paths(&parent)?;
        let mapped = super::sync::mapped_repositories(&parent)?;
        let paths = submodules.iter().map(|path| (path, false)).chain(
            mapped
                .iter()
                .filter(|path| !submodules.contains(*path))
                .map(|path| (path, true)),
        );
        for (path, independent) in paths {
            if entries.len() >= MAX_REPOSITORIES {
                return Err(GitError::TooManyFiles);
            }
            let child = parent.join(path);
            let available = initialized(&parent, path)
                && (!independent || child.canonicalize().ok().as_deref() == Some(&child));
            let relative = child.strip_prefix(root).map_err(|_| GitError::File)?;
            entries.push(Entry {
                root: execution_path(&child),
                path: relative.to_string_lossy().replace('\\', "/"),
                available,
                independent,
            });
            if available {
                let canonical = child.canonicalize().map_err(|_| GitError::File)?;
                if visited.insert(canonical.clone()) {
                    pending.push(canonical);
                }
            }
        }
    }
    entries.sort_by(|left, right| left.path.cmp(&right.path));
    Ok(entries)
}

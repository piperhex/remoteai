//! Keep parallel snapshots isolated from GUI mutations without serializing independent reads.
use super::{directory, output, GitError, Result};
use crate::codex_gui::platform::comparable_path;
use std::{
    path::{Path, PathBuf},
    sync::{Arc, RwLock, Weak},
};

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum Access {
    Read,
    Write,
    Checkout,
    Unlocked,
}

/// A new checkout is outside every existing repository. Only overlapping paths
/// must stay unavailable during its transfer, working tree setup and submodules.
#[derive(Default)]
pub(in crate::codex_gui) struct Checkouts(Vec<Weak<PathBuf>>);

fn path_key(path: &Path) -> PathBuf {
    PathBuf::from(comparable_path(&path.to_string_lossy()))
}

impl Checkouts {
    fn active(&self) -> bool {
        self.0.iter().any(|target| target.strong_count() != 0)
    }

    pub(super) fn check_destination(&self, path: &Path) -> Result<()> {
        self.check(&path_key(path))
    }

    fn check(&self, path: &Path) -> Result<()> {
        if self
            .0
            .iter()
            .filter_map(Weak::upgrade)
            .any(|target| path.starts_with(target.as_path()) || target.starts_with(path))
        {
            return Err(GitError::Locked);
        }
        Ok(())
    }

    pub(in crate::codex_gui) fn check_cwd(&self, cwd: &str) -> Result<()> {
        if !self.active() {
            return Ok(());
        }
        let cwd = directory(cwd)?;
        self.check_destination(&cwd)?;
        // A checkout hook can create a linked worktree outside the reserved path
        // while recursive submodule transfers are still using the common Git dir.
        // A normal repository has its own .git directory and needs no extra process.
        for parent in cwd.ancestors() {
            match parent.join(".git").symlink_metadata() {
                Ok(meta) if meta.is_dir() => return Ok(()),
                Ok(_) => {
                    let common = output(
                        &cwd,
                        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
                    )?;
                    return self.check_destination(&directory(&common)?);
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                Err(_) => return Err(GitError::Directory),
            }
        }
        Ok(())
    }
}

/// Register the canonical target under the same write lock used for admission
/// of ordinary operations. The returned handle releases it even on cancellation.
pub(super) fn reserve_checkout(lock: &RwLock<Checkouts>, target: &Path) -> Result<Arc<PathBuf>> {
    let key = Arc::new(path_key(target));
    let mut checkouts = lock.write().map_err(|_| GitError::Operation)?;
    checkouts.0.retain(|target| target.strong_count() > 0);
    checkouts.check(&key)?;
    checkouts.0.push(Arc::downgrade(&key));
    Ok(key)
}

/// Hold the guard for the entire synchronous operation, on a blocking worker only.
/// A writer with additional destinations checks them against the same active reservations.
pub(super) fn with_guard<T>(
    lock: &RwLock<Checkouts>,
    access: Access,
    cwd: Option<&str>,
    operation: impl FnOnce(Option<&Checkouts>) -> Result<T>,
) -> Result<T> {
    match access {
        Access::Read => {
            let guard = lock.read().map_err(|_| GitError::Operation)?;
            if let Some(cwd) = cwd {
                guard.check_cwd(cwd)?;
            }
            operation(None)
        }
        Access::Write => {
            let guard = lock.write().map_err(|_| GitError::Operation)?;
            if let Some(cwd) = cwd {
                guard.check_cwd(cwd)?;
            }
            operation(guard.active().then_some(&guard))
        }
        Access::Checkout => {
            // The synchronous clone API targets an existing empty directory.
            let path = directory(cwd.ok_or(GitError::Directory)?)?;
            let _checkout = reserve_checkout(lock, &path)?;
            operation(None)
        }
        Access::Unlocked => operation(None),
    }
}

//! Separate names in the worktree from the files we actually verified. Git's index lock
//! excludes other Git writers, but an editor can replace any of those names at any time.
use super::{
    changes::{file_stamp, Changes},
    validate_file, Action, GitError, IndexTransaction, Result,
};
use std::{fs, io::ErrorKind, path::Path};

mod files;
mod index;
#[cfg(test)]
mod tests;

struct Entry<'a> {
    path: &'a str,
    original: Option<files::Fingerprint>,
}

pub(super) struct Plan<'a> {
    root: &'a Path,
    files: Vec<Entry<'a>>,
    added: Vec<String>,
}

impl<'a> Plan<'a> {
    pub(super) fn new(
        root: &'a Path,
        current: &'a Changes,
        paths: &[String],
        action: Action,
    ) -> Result<Self> {
        let confirmed = action == Action::DeleteAndUnstageAdded;
        let mut files = Vec::with_capacity(paths.len());
        let mut added = Vec::new();
        for file in &current.files {
            if paths.binary_search(&file.path).is_err() {
                continue;
            }
            let path = file.path.as_str();
            validate_file(root, path)?;
            let target = root.join(path);
            let original = files::fingerprint(&target)?;
            let stamp = file_stamp(root, file)?;
            if file.version != current.file_version(root, file, &stamp) || file.submodule {
                return Err(GitError::Changed);
            }
            // Missing skip-worktree entries can still appear clean. Legacy deletes can
            // skip an absent path, but it must never authorize unstaging its only copy.
            if confirmed
                && (original.is_none() || file.status.ends_with('D') || file.status == "D ")
            {
                return Err(GitError::Changed);
            }
            if confirmed && file.unstage_on_delete {
                added.push(file.path.clone());
            }
            files.push(Entry { path, original });
        }
        if files.len() != paths.len() {
            return Err(GitError::Changed);
        }
        Ok(Self { root, files, added })
    }

    fn prepare(self, tx: &'a IndexTransaction) -> Result<Pending<'a>> {
        if !self.added.is_empty() {
            index::unstage(tx, self.root, &self.added)?;
        }
        tx.verify()?;
        Ok(Pending {
            storage: files::private_directory(tx.directory()?)?,
            plan: self,
            tx,
            moved: 0,
        })
    }

    pub(super) fn execute(self, tx: &'a IndexTransaction) -> Result<()> {
        self.prepare(tx)?.apply()
    }
}

struct Pending<'a> {
    storage: std::path::PathBuf,
    plan: Plan<'a>,
    tx: &'a IndexTransaction,
    moved: usize,
}

impl Pending<'_> {
    fn apply(mut self) -> Result<()> {
        let result = self.withdraw().and_then(|()| self.publish());
        self.finish(result)
    }

    fn withdraw(&mut self) -> Result<()> {
        for entry in &self.plan.files {
            if entry.original.is_some() {
                files::withdraw(self.plan.root, &self.storage, entry.path)?;
            }
            self.moved += 1;
        }
        Ok(())
    }

    fn publish(&self) -> Result<()> {
        for entry in &self.plan.files {
            self.check_contents(entry)?;
        }
        self.publish_checked()
    }

    fn check_contents(&self, entry: &Entry<'_>) -> Result<()> {
        // Rename changes ctime. Verify the actual moved bytes and identity
        // instead of comparing their status stamp across a rename.
        if files::fingerprint(&self.storage.join(entry.path))? != entry.original {
            return Err(GitError::Changed);
        }
        Ok(())
    }

    fn publish_checked(&self) -> Result<()> {
        // An editor with an open descriptor may have saved an early entry
        // while we were hashing the rest of the batch. Check public names
        // last so that a slow hash cannot hide a concurrent recreation.
        for entry in self.plan.files.iter().rev() {
            self.check_contents(entry)?;
        }
        for entry in &self.plan.files {
            validate_file(self.plan.root, entry.path)?;
            match fs::symlink_metadata(self.plan.root.join(entry.path)) {
                Err(error) if error.kind() == ErrorKind::NotFound => {}
                _ => return Err(GitError::Changed),
            }
        }
        if self.plan.added.is_empty() {
            self.tx.verify()
        } else {
            self.tx.publish()
        }
    }

    fn finish(self, result: Result<()>) -> Result<()> {
        let mut retained = false;
        for entry in self.plan.files[..self.moved].iter().rev() {
            if entry.original.is_none() {
                continue;
            }
            if self.finish_entry(entry, result.is_ok()).is_err() {
                retained = true;
            }
        }
        files::remove_empty_directories(
            &self.storage,
            self.plan.files.iter().map(|entry| entry.path),
        );
        if retained {
            // The original relative names remain recoverable under the worktree's Git directory.
            eprintln!(
                "Git delete backup retained in {:?}",
                self.storage.file_name()
            );
            return Err(GitError::UpdateRestore);
        }
        result
    }

    fn finish_entry(&self, entry: &Entry<'_>, published: bool) -> Result<()> {
        let held = self.storage.join(entry.path);
        // A Unix writer can still save through an open descriptor while the index
        // is published. Restore late edits as new worktree content. Never unlink a
        // public path or discard a copy we can no longer verify.
        if published && files::fingerprint(&held).is_ok_and(|current| current == entry.original) {
            return fs::remove_file(held).map_err(|_| GitError::Operation);
        }
        files::restore(self.plan.root, &self.storage, entry.path)
    }
}

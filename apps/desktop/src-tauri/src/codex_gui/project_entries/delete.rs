//! Delete only preflighted entries. Never retry a failed recursive delete on an unscanned tree.
use super::{tree, Error, Result};
use std::path::Path;

/// Keep the public error code readable by existing clients. Updated file browsers use the
/// optional details to distinguish preflight failures from a partially completed delete.
pub(super) fn message(reason: &str, removed: usize) -> serde_json::Value {
    serde_json::json!({
        "code": "client.projectBrowser.unableToCompleteTheActionCheckThatTheFileExists",
        "params": { "reason": reason, "removed": removed },
    })
}

#[cfg(unix)]
#[path = "delete_unix.rs"]
mod platform;

#[cfg(all(test, unix))]
#[path = "delete_tests.rs"]
mod tests;

#[cfg(not(unix))]
mod platform {
    use super::super::paths;
    use super::*;
    use crate::codex_gui::platform::execution_path;
    use std::fs;

    pub(super) struct Plan<'a> {
        root: &'a Path,
        entries: Vec<tree::Entry>,
    }

    impl<'a> Plan<'a> {
        pub(super) fn new(root: &'a Path, source: &Path) -> Result<Self> {
            let entries = tree::scan(source)?;
            for entry in &entries {
                if paths::resolve(root, &execution_path(&entry.path))? != entry.path {
                    return Err(Error::Path);
                }
                let metadata = fs::symlink_metadata(&entry.path).map_err(|_| Error::Operation)?;
                if metadata.is_file() && metadata.permissions().readonly() {
                    return Err(Error::Locked);
                }
            }
            Ok(Self { root, entries })
        }

        pub(super) fn execute(self) -> Result<()> {
            for (removed, entry) in self.entries.iter().rev().enumerate() {
                self.remove(entry)
                    .map_err(|error| failure(error, removed))?;
            }
            Ok(())
        }

        fn remove(&self, entry: &tree::Entry) -> Result<()> {
            let path = paths::resolve(self.root, &execution_path(&entry.path))?;
            if path != entry.path {
                return Err(Error::Path);
            }
            if entry.directory {
                fs::remove_dir(path)
            } else {
                fs::remove_file(path)
            }
            .map_err(|_| Error::Operation)
        }
    }
}

pub(super) fn remove(root: &Path, source: &Path) -> Result<()> {
    platform::Plan::new(root, source)?.execute()
}

fn failure(error: Error, removed: usize) -> Error {
    if removed == 0 {
        error
    } else {
        Error::PartialDelete { removed }
    }
}

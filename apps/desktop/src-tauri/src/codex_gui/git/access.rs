//! Keep parallel snapshots isolated from GUI mutations without serializing independent reads.
use super::{GitError, Result};
use std::sync::RwLock;

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum Access {
    Read,
    Write,
    Unlocked,
}

/// Hold the guard for the entire synchronous operation, on a blocking worker only.
pub(super) fn with_guard<T>(
    lock: &RwLock<()>,
    access: Access,
    operation: impl FnOnce() -> Result<T>,
) -> Result<T> {
    match access {
        Access::Read => {
            let _guard = lock.read().map_err(|_| GitError::Operation)?;
            operation()
        }
        Access::Write => {
            let _guard = lock.write().map_err(|_| GitError::Operation)?;
            operation()
        }
        Access::Unlocked => operation(),
    }
}

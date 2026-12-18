//! Ordinary proxy discovery and explicit AgentHub refreshes have independent time budgets.
use std::{cell::Cell, cell::RefCell, future::Future, time::Duration};
use tokio::{sync::watch, time::Instant};

const OFFICIAL_TIMEOUT: Duration = Duration::from_secs(60);
pub(crate) const GUI_REFRESH_TIMEOUT: Duration = Duration::from_secs(140);
const CREDENTIAL_TIMEOUT: Duration = Duration::from_secs(3);

thread_local! {
    static DEADLINE: Cell<Option<Instant>> = const { Cell::new(None) };
    static CANCELLATION: RefCell<Option<watch::Receiver<()>>> = const { RefCell::new(None) };
}

pub(super) struct Scope {
    previous: Option<Instant>,
    cancellation: Option<watch::Receiver<()>>,
}

impl Scope {
    pub(super) fn enter() -> Self {
        Self::until(Instant::now() + OFFICIAL_TIMEOUT)
    }

    pub(super) fn until(deadline: Instant) -> Self {
        Self {
            previous: DEADLINE.replace(Some(deadline)),
            cancellation: cancellation(),
        }
    }

    /// Agent Hub runs the backup in parallel, so the official request gets the full budget.
    pub(super) fn gui(cancel: watch::Receiver<()>, started: Instant) -> Self {
        let scope = Self::until(started + GUI_REFRESH_TIMEOUT);
        CANCELLATION.set(Some(cancel));
        scope
    }
}

impl Drop for Scope {
    fn drop(&mut self) {
        DEADLINE.set(self.previous);
        CANCELLATION.set(self.cancellation.take());
    }
}

pub(super) fn current() -> Option<Instant> {
    DEADLINE.get()
}

pub(super) fn cancellation() -> Option<watch::Receiver<()>> {
    CANCELLATION.with_borrow(Clone::clone)
}

/// Dropping the refresh sender interrupts both header waits and streaming body reads.
pub(super) async fn cancellable<T>(
    cancel: Option<watch::Receiver<()>>,
    task: impl Future<Output = T>,
) -> Option<T> {
    let Some(mut cancel) = cancel else {
        return Some(task.await);
    };
    tokio::select! {
        biased;
        _ = cancel.changed() => None,
        result = task => Some(result),
    }
}

#[derive(Debug, thiserror::Error)]
#[error("Model catalog request timed out")]
pub(super) struct Expired;

pub(super) fn credential_timeout(default: Duration) -> Result<Duration, Expired> {
    let Some(deadline) = current() else {
        return Ok(default);
    };
    let remaining = deadline.saturating_duration_since(Instant::now());
    if remaining.is_zero() {
        return Err(Expired);
    }
    Ok(remaining.min(CREDENTIAL_TIMEOUT))
}

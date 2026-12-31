//! WebView2 invalidates a download's callbacks and controls when its originating controller
//! closes. Unload the page on dismissal, but keep that controller until its last transfer ends.
use crate::provider_browser::BrowserRequest;
use std::sync::{Arc, Mutex, MutexGuard};
use tauri::{Manager, Webview};
use tokio_util::sync::CancellationToken;
use tokio_util::task::{task_tracker::TaskTrackerToken, TaskTracker};

enum State {
    Open,
    Hidden(CancellationToken),
    Closed,
}

impl Drop for State {
    fn drop(&mut self) {
        if let Self::Hidden(stop) = self {
            stop.cancel();
        }
    }
}

pub(in crate::provider_browser) struct Owner {
    pub(super) incognito: bool,
    reusable: bool,
    pub(super) transfers: TaskTracker,
    // Only placement and cleanup workers serialize tab changes. COM callbacks use the tracker alone.
    state: Mutex<State>,
}

impl tauri::Resource for Owner {}

impl Owner {
    pub(in crate::provider_browser) fn attach(
        view: &Webview,
        incognito: bool,
        custom: bool,
    ) -> Arc<Self> {
        let owner = Arc::new(Self::new(incognito, custom));
        view.resources_table().add_arc(owner.clone());
        owner
    }

    fn new(incognito: bool, custom: bool) -> Self {
        Self {
            incognito,
            reusable: !incognito && !custom,
            transfers: TaskTracker::new(),
            state: Mutex::new(State::Open),
        }
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|error| error.into_inner())
    }

    fn get(view: &Webview) -> Option<Arc<Self>> {
        let resources = view.resources_table();
        let owner = resources
            .names()
            .find_map(|(id, _)| resources.get::<Self>(id).ok());
        owner
    }

    pub(super) fn track(&self) -> Option<TaskTrackerToken> {
        // Reserve first so a concurrent dismissal either sees this transfer or rejects it.
        let token = self.transfers.token();
        (!self.transfers.is_closed()).then_some(token)
    }

    fn restore(&self) -> bool {
        let mut state = self.state();
        if !self.reusable || matches!(*state, State::Closed) {
            return false;
        }
        *state = State::Open;
        self.transfers.reopen();
        true
    }

    fn release_when_idle(self: &Arc<Self>, view: Webview, stop: CancellationToken) {
        let owner = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            tokio::select! {
                _ = stop.cancelled() => return,
                _ = owner.transfers.wait() => {}
            }
            tauri::async_runtime::spawn_blocking(move || {
                let mut state = owner.state();
                if stop.is_cancelled() {
                    return;
                }
                if let Err(error) = destroy(&view, &mut state) {
                    eprintln!("Could not close browser download controller: {error}");
                }
            });
        });
    }
}

pub(in crate::provider_browser) fn dismissed(view: &Webview) -> bool {
    Owner::get(view).is_some_and(|owner| owner.transfers.is_closed())
}

/// A renderer remount may restore the same tab ID while it is still downloading. Never
/// reuse a dismissed controller across private sessions, custom headers or proxy mappings.
pub(in crate::provider_browser) fn can_show(
    view: &Webview,
    request: &BrowserRequest,
    mapped: bool,
) -> bool {
    let Some(owner) = Owner::get(view) else {
        return true;
    };
    if !owner.transfers.is_closed() {
        return true;
    }
    !request.incognito
        && request.headers.is_empty()
        && !mapped
        && request.navigate
        && owner.restore()
}

/// Called on a worker after the view has been muted and hidden. Profile replacement must
/// always destroy the old controller, even when a tab dismissal was already deferred.
pub(in crate::provider_browser) fn close(
    view: &Webview,
    allow_downloads: bool,
) -> tauri::Result<()> {
    let Some(owner) = Owner::get(view) else {
        return view.close();
    };
    let mut state = owner.state();
    let first = owner.transfers.close();
    if owner.transfers.is_empty() {
        return destroy(view, &mut state);
    }
    if allow_downloads {
        if !first {
            return Ok(());
        }
        match unload(view) {
            Ok(()) => {
                let stop = CancellationToken::new();
                *state = State::Hidden(stop.clone());
                owner.release_when_idle(view.clone(), stop);
                return Ok(());
            }
            Err(error) => eprintln!("Could not unload browser download page: {error}"),
        }
    }
    super::disconnected::before_close(view, owner.transfers.clone())?;
    destroy(view, &mut state)
}

fn destroy(view: &Webview, state: &mut State) -> tauri::Result<()> {
    // A second close would unregister a replacement WebView with the same label.
    if !matches!(state, State::Closed) {
        view.close()?;
        *state = State::Closed;
    }
    Ok(())
}

fn unload(view: &Webview) -> tauri::Result<()> {
    // Detached tab windows can close immediately after their last visible tab disappears.
    if view.window().label() != "main" {
        if let Some(main) = view.app_handle().get_window("main") {
            view.reparent(&main)?;
            view.hide()?;
        }
    }
    view.navigate(url::Url::parse("about:blank").map_err(tauri::Error::InvalidUrl)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn dismissal_rejects_new_transfers_and_waits_for_all_existing_downloads() {
        let owner = Owner::new(false, false);
        let first = owner.track().unwrap();
        let second = owner.track().unwrap();
        assert!(owner.transfers.close());
        assert!(owner.track().is_none());
        drop(first);
        assert_eq!(owner.transfers.len(), 1);
        drop(second);
        owner.transfers.wait().await;
        assert!(owner.transfers.is_empty());
    }

    #[test]
    fn only_an_ordinary_remount_can_cancel_deferred_close() {
        for (private, custom) in [(true, false), (false, true), (false, false)] {
            let owner = Owner::new(private, custom);
            let stop = CancellationToken::new();
            owner.transfers.close();
            *owner.state() = State::Hidden(stop.clone());
            let reusable = !private && !custom;
            assert_eq!(owner.restore(), reusable);
            assert_eq!(stop.is_cancelled(), reusable);
            assert_eq!(owner.track().is_some(), reusable);
            *owner.state() = State::Closed;
            assert!(!owner.restore());
        }
    }
}

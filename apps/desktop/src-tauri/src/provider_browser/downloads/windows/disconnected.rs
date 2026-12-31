//! A crashed or forcibly replaced WebView cannot be paused or cancelled. Verify the
//! destination off the UI thread and allow removal without masking live cancellation errors.
use super::{emit, files, perform, Action, Snapshot, Status, Transfer, TRANSFERS};
use tauri::{AppHandle, Manager, Webview};
use tokio_util::task::TaskTracker;
use webview2_com::{
    Microsoft::Web::WebView2::Win32::{
        ICoreWebView2, COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED,
        COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS,
        COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
    },
    ProcessFailedEventHandler,
};
use windows::{
    core::Error,
    Win32::Foundation::{
        CO_E_OBJNOTCONNECTED, ERROR_INVALID_STATE, RO_E_CLOSED, RPC_E_DISCONNECTED,
        RPC_E_SERVER_DIED, RPC_E_SERVER_DIED_DNE,
    },
};

pub(super) fn observe(
    core: &ICoreWebView2,
    app: AppHandle,
    transfers: TaskTracker,
) -> windows::core::Result<()> {
    // SAFETY: Both installation and the process failure callback run on the controller's apartment.
    unsafe {
        core.add_ProcessFailed(
            &ProcessFailedEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args {
                    let mut kind = Default::default();
                    args.ProcessFailedKind(&mut kind)?;
                    // A renderer crash alone does not stop browser-owned downloads.
                    if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED {
                        retire(&app, &transfers, false);
                    }
                }
                Ok(())
            })),
            &mut 0,
        )
    }
}

/// A profile switch must stop using the old session. Queue cancellation before the
/// controller closes, while WebView2 can still stop its network and file writes.
pub(super) fn before_close(view: &Webview, transfers: TaskTracker) -> tauri::Result<()> {
    let app = view.app_handle().clone();
    view.run_on_main_thread(move || retire(&app, &transfers, true))
}

fn retire(app: &AppHandle, transfers: &TaskTracker, cancel: bool) {
    let ids = TRANSFERS.with_borrow(|items| {
        items
            .iter()
            .filter(|(_, item)| {
                item.lease
                    .as_ref()
                    .is_some_and(|token| TaskTracker::ptr_eq(token.task_tracker(), transfers))
            })
            .map(|(id, _)| id.clone())
            .collect::<Vec<_>>()
    });
    for id in ids {
        if cancel {
            // Cancel can synchronously dispatch a state event. Keep the map unborrowed.
            if let Some(mut item) = TRANSFERS.with_borrow_mut(|items| items.remove(&id)) {
                if let Err(error) = perform(&mut item, Action::Remove) {
                    eprintln!("Could not cancel replaced browser download: {error}");
                }
                TRANSFERS.with_borrow_mut(|items| items.insert(id.clone(), item));
            }
        }
        recover(app, &id);
    }
}

pub(super) fn unavailable(error: &Error) -> bool {
    error.code() == ERROR_INVALID_STATE.to_hresult()
        || matches!(
            error.code(),
            RO_E_CLOSED
                | CO_E_OBJNOTCONNECTED
                | RPC_E_DISCONNECTED
                | RPC_E_SERVER_DIED
                | RPC_E_SERVER_DIED_DNE
        )
}

pub(super) fn can_forget(item: &Transfer) -> bool {
    if item.lease.is_none() && item.preview.is_none() {
        return true;
    }
    let super::Engine::Browser(operation) = &item.engine else {
        return false;
    };
    let mut state = COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS;
    // SAFETY: execute removed this operation from the map on its owning apartment.
    match unsafe { operation.State(&mut state) } {
        Ok(()) => state == COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED,
        Err(state_error) => unavailable(&state_error),
    }
}

pub(super) fn recover(app: &AppHandle, id: &str) {
    let Some(snapshot) = TRANSFERS.with_borrow_mut(|items| {
        let item = items.get_mut(id)?;
        // Release once. A list update and a user action can detect the same disconnect.
        drop(item.lease.take()?);
        if let super::Engine::Preparing(pending) = &mut item.engine {
            pending.stop_opening();
        }
        Some(item.snapshot.clone())
    }) else {
        return;
    };
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let complete = confirmed(&app, &snapshot);
        let events = app.clone();
        if app
            .run_on_main_thread(move || finish(&events, snapshot, complete))
            .is_err()
        {
            eprintln!("Browser download recovery unavailable");
        }
    });
}

fn confirmed(app: &AppHandle, snapshot: &Snapshot) -> bool {
    if snapshot.status != Status::Downloading
        || snapshot.awaiting_confirmation
        || snapshot.received > snapshot.size
    {
        return false;
    }
    uuid::Uuid::parse_str(&snapshot.id).is_ok_and(|id| {
        files::restore_destination(app, id, &snapshot.name, snapshot.size).is_some()
    })
}

fn finish(app: &AppHandle, mut snapshot: Snapshot, complete: bool) {
    let changed = TRANSFERS.with_borrow_mut(|items| {
        let Some(item) = items.get_mut(&snapshot.id) else {
            return false;
        };
        if item.snapshot.sequence != snapshot.sequence {
            return false;
        }
        snapshot.sequence += 1;
        snapshot.awaiting_confirmation = false;
        snapshot.can_resume = false;
        snapshot.retryable = false;
        snapshot.status = Status::Failed;
        if complete {
            snapshot.received = snapshot.size;
            snapshot.status = Status::Completed;
        }
        item.pending = None;
        item.snapshot = snapshot.clone();
        true
    });
    if changed {
        emit(app, "browser-download", snapshot);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::Foundation::{E_ACCESSDENIED, E_FAIL, RPC_E_CALL_REJECTED};

    #[test]
    fn only_definitive_controller_loss_releases_a_transfer() {
        for code in [
            ERROR_INVALID_STATE.to_hresult(),
            RO_E_CLOSED,
            RPC_E_DISCONNECTED,
        ] {
            assert!(unavailable(&Error::from_hresult(code)));
        }
        for code in [E_ACCESSDENIED, E_FAIL, RPC_E_CALL_REJECTED] {
            assert!(!unavailable(&Error::from_hresult(code)));
        }
    }
}

use super::{files, links, Action, Error, Result, Snapshot, Status};
use std::{cell::RefCell, collections::HashMap, path::PathBuf};
use tauri::{AppHandle, Emitter};
use tokio_util::task::task_tracker::TaskTrackerToken;
use webview2_com::{
    take_pwstr, BytesReceivedChangedEventHandler, DownloadStartingEventHandler,
    Microsoft::Web::WebView2::Win32::*, NavigationStartingEventHandler, StateChangedEventHandler,
};
use windows::core::{Interface, HSTRING, PWSTR};
mod disconnected;
pub(in crate::provider_browser) mod owner;
pub(in crate::provider_browser) mod pdf;

struct Transfer {
    operation: ICoreWebView2DownloadOperation,
    pending: Option<(
        ICoreWebView2DownloadStartingEventArgs,
        ICoreWebView2Deferral,
    )>,
    snapshot: Snapshot,
    paused_by_user: bool,
    path: PathBuf,
    preview: Option<pdf::Preview>,
    link_write: Option<tauri::async_runtime::JoinHandle<()>>,
    lease: Option<TaskTrackerToken>,
}

// COM interfaces never leave their owning UI apartment. Commands dispatch onto that apartment.
thread_local! { static TRANSFERS: RefCell<HashMap<String, Transfer>> = RefCell::default(); }

pub(in crate::provider_browser) fn install(
    core: &ICoreWebView2,
    app: AppHandle,
    owner: std::sync::Arc<owner::Owner>,
) -> windows::core::Result<()> {
    disconnected::observe(core, app.clone(), owner.transfers.clone())?;
    // SAFETY: Installation and retained event callbacks run on the live WebView2 COM apartment.
    unsafe {
        // The opener may still hold a reference to the dismissed tab. Keep it blank
        // until it is either reclaimed by the host or destroyed after the download.
        let transfers = owner.transfers.clone();
        core.add_NavigationStarting(
            &NavigationStartingEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args.filter(|_| transfers.is_closed()) {
                    let mut uri = PWSTR::null();
                    args.Uri(&mut uri)?;
                    if take_pwstr(uri) != "about:blank" {
                        args.SetCancel(true)?;
                    }
                }
                Ok(())
            })),
            &mut 0,
        )?;
        let core: ICoreWebView2_4 = core.cast()?;
        core.add_DownloadStarting(
            &DownloadStartingEventHandler::create(Box::new(move |sender, args| {
                let Some(args) = args else {
                    return Ok(());
                };
                if let Err(error) = start(&app, sender.as_ref(), &args, &owner) {
                    args.SetCancel(true)?;
                    eprintln!("Browser download setup failed: {error}");
                    return Err(error);
                }
                Ok(())
            })),
            &mut 0,
        )?;
    }
    Ok(())
}

fn start(
    app: &AppHandle,
    sender: Option<&ICoreWebView2>,
    args: &ICoreWebView2DownloadStartingEventArgs,
    owner: &owner::Owner,
) -> windows::core::Result<()> {
    // SAFETY: Invoked only by DownloadStarting on its owning COM apartment; COM strings are consumed once.
    unsafe {
        let Some(token) = owner.track() else {
            return args.SetCancel(true);
        };
        let operation = args.DownloadOperation()?;
        let mut uri = PWSTR::null();
        operation.Uri(&mut uri)?;
        let uri = take_pwstr(uri);
        let mut suggested = PWSTR::null();
        args.ResultFilePath(&mut suggested)?;
        let id = uuid::Uuid::new_v4().to_string();
        let suggested = take_pwstr(suggested);
        let preview = pdf::prepare(&operation, sender, &uri, &suggested)?;
        let path = preview
            .as_ref()
            .map_or_else(
                || files::target(app, &id, &suggested),
                |preview| Ok(preview.file.path.clone()),
            )
            .map_err(|_| windows::core::Error::from_hresult(windows::Win32::Foundation::E_FAIL))?;
        args.SetResultFilePath(&HSTRING::from(path.to_string_lossy().as_ref()))?;
        args.SetHandled(true)?;
        let pending = if super::insecure(&uri) {
            Some((args.clone(), args.GetDeferral()?))
        } else {
            None
        };
        let mut snapshot = Snapshot::new(id.clone(), &path, &uri, pending.is_some());
        if owner.incognito {
            snapshot.download_url = None;
            snapshot.can_copy_link = false;
        }
        observe(&operation, app, &id)?;
        let link_write = if preview.is_none() {
            links::archive(app, &snapshot)
        } else {
            None
        };
        TRANSFERS.with_borrow_mut(|items| {
            items.insert(
                id.clone(),
                Transfer {
                    operation,
                    pending,
                    snapshot,
                    paused_by_user: false,
                    path,
                    lease: preview.is_none().then_some(token),
                    preview,
                    link_write,
                },
            )
        });
        publish(app, &id).inspect_err(|_| {
            TRANSFERS.with_borrow_mut(|items| items.remove(&id));
        })
    }
}

fn observe(
    operation: &ICoreWebView2DownloadOperation,
    app: &AppHandle,
    id: &str,
) -> windows::core::Result<()> {
    let progress_app = app.clone();
    let progress_id = id.to_string();
    let state_app = app.clone();
    let state_id = id.to_string();
    // SAFETY: The operation retains both handlers on the COM apartment. No interface crosses threads.
    unsafe {
        operation.add_BytesReceivedChanged(
            &BytesReceivedChangedEventHandler::create(Box::new(move |_, _| {
                publish(&progress_app, &progress_id)
            })),
            &mut 0,
        )?;
        operation.add_StateChanged(
            &StateChangedEventHandler::create(Box::new(move |_, _| publish(&state_app, &state_id))),
            &mut 0,
        )?;
    }
    Ok(())
}

fn publish(app: &AppHandle, id: &str) -> windows::core::Result<()> {
    let value = TRANSFERS.with_borrow_mut(|items| -> windows::core::Result<_> {
        let Some(item) = items.get_mut(id) else {
            return Ok(None);
        };
        // Drop late notifications after a terminal state or controller retirement.
        if item.preview.is_none() && item.lease.is_none() {
            return Ok(None);
        }
        let previous = item.snapshot.status;
        refresh(item)?;
        if item.snapshot.status == Status::Completed
            || (item.snapshot.status == Status::Failed && !item.snapshot.can_resume)
        {
            item.lease = None;
        }
        item.snapshot.sequence += 1;
        if let Some(preview) = &item.preview {
            preview.status.send_replace(item.snapshot.status);
            return Ok((item.snapshot.sequence == 1)
                .then(|| ("browser-pdf-preview", item.snapshot.clone())));
        }
        if previous != Status::Completed && item.snapshot.status == Status::Completed {
            files::completed(app.clone(), id.to_string(), item.path.clone());
        }
        Ok(Some(("browser-download", item.snapshot.clone())))
    })?;
    if let Some((event, snapshot)) = value {
        emit(app, event, snapshot);
    }
    Ok(())
}

fn emit(app: &AppHandle, event: &str, snapshot: Snapshot) {
    if event == "browser-download" {
        crate::download_files::push::changed(app);
    }
    if let Err(error) = app.emit_to("main", event, snapshot) {
        eprintln!("Browser download notification failed: {error}");
    }
}

fn refresh(item: &mut Transfer) -> windows::core::Result<()> {
    // SAFETY: The transfer and its operation are accessed only on the COM apartment.
    unsafe {
        let mut size = 0;
        let mut received = 0;
        item.operation.TotalBytesToReceive(&mut size)?;
        item.operation.BytesReceived(&mut received)?;
        item.snapshot.size = size.max(0) as u64;
        item.snapshot.received = received.max(0) as u64;
        if item.pending.is_some() {
            return Ok(());
        }
        let mut state = COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS;
        item.operation.State(&mut state)?;
        if state == COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED {
            item.snapshot.status = Status::Completed;
            item.snapshot.can_resume = false;
            item.snapshot.retryable = false;
            return Ok(());
        }
        let mut reason = COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_NONE;
        let mut resume = false.into();
        item.operation.InterruptReason(&mut reason)?;
        item.operation.CanResume(&mut resume)?;
        item.snapshot.can_resume = resume.as_bool();
        item.snapshot.retryable = state == COREWEBVIEW2_DOWNLOAD_STATE_INTERRUPTED
            && item.snapshot.can_resume
            && !item.paused_by_user
            && matches!(
                reason,
                COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_NETWORK_DISCONNECTED
                    | COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_NETWORK_FAILED
                    | COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_NETWORK_SERVER_DOWN
                    | COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_NETWORK_TIMEOUT
                    | COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_SERVER_CONTENT_LENGTH_MISMATCH
            );
        item.snapshot.status = match state {
            COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS => Status::Downloading,
            _ if item.paused_by_user
                || reason == COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_USER_PAUSED =>
            {
                Status::Paused
            }
            _ => Status::Failed,
        };
    }
    Ok(())
}

// A small file can have all its bytes at DownloadStarting, before WebView2 finalizes it.
// Reconcile missed terminal events during the existing list request, without emitting progress
// or incrementing sequence numbers on every poll. Never hold the map borrow during a COM call.
fn reconcile_downloads(app: &AppHandle) {
    let active: Vec<_> = TRANSFERS.with_borrow(|items| {
        items
            .iter()
            .filter(|(_, item)| item.lease.is_some())
            .map(|(id, item)| (id.clone(), item.operation.clone(), item.snapshot.status))
            .collect()
    });
    for (id, operation, previous) in active {
        let mut state = COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS;
        // SAFETY: list dispatches onto the apartment that owns this operation.
        if let Err(error) = unsafe { operation.State(&mut state) } {
            if disconnected::unavailable(&error) {
                disconnected::recover(app, &id);
            }
            continue;
        }
        if previous != Status::Downloading || state == COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS {
            continue;
        }
        if let Err(error) = publish(app, &id) {
            eprintln!("Browser download reconciliation failed: {error}");
        }
    }
}

pub(super) async fn list(app: &AppHandle) -> Result<Vec<Snapshot>> {
    let (send, receive) = tokio::sync::oneshot::channel();
    let events = app.clone();
    app.run_on_main_thread(move || {
        reconcile_downloads(&events);
        let items = TRANSFERS.with_borrow(|items| {
            items
                .values()
                .filter(|item| item.preview.is_none())
                .map(|item| item.snapshot.clone())
                .collect()
        });
        if send.send(items).is_err() {
            eprintln!("Browser download list receiver closed");
        }
    })
    .map_err(|_| Error::Unavailable)?;
    receive.await.map_err(|_| Error::Unavailable)
}

pub(super) async fn live_link(app: &AppHandle, id: String) -> Result<Option<String>> {
    live_download(app, id, |item| item.snapshot.download_url.clone()).await
}

pub(super) async fn completed_path(app: &AppHandle, id: String) -> Result<Option<PathBuf>> {
    live_download(app, id, |item| {
        (item.snapshot.status == Status::Completed).then(|| item.path.clone())
    })
    .await
}

async fn live_download<T: Send + 'static>(
    app: &AppHandle,
    id: String,
    read: fn(&Transfer) -> Option<T>,
) -> Result<Option<T>> {
    let (send, receive) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        let value = TRANSFERS.with_borrow(|items| {
            items
                .get(&id)
                .filter(|item| item.preview.is_none())
                .and_then(read)
        });
        if send.send(value).is_err() {
            eprintln!("Browser download receiver closed");
        }
    })
    .map_err(|_| Error::Unavailable)?;
    receive.await.map_err(|_| Error::Unavailable)
}

pub(super) async fn control(app: &AppHandle, id: String, action: Action) -> Result<()> {
    let (send, receive) = tokio::sync::oneshot::channel();
    let events = app.clone();
    app.run_on_main_thread(move || {
        let write = if matches!(action, Action::Remove) {
            TRANSFERS.with_borrow_mut(|items| items.get_mut(&id)?.link_write.take())
        } else {
            None
        };
        let result = execute(&id, action);
        // A rejected automatic resume still produces a snapshot for the remaining retry budget.
        let result = if result.is_ok() || matches!(action, Action::AutoRetry) {
            publish(&events, &id).and(result)
        } else {
            result
        };
        if result.is_err() {
            // A rejected operation does not on its own prove that the controller is gone.
            reconcile_downloads(&events);
        }
        if send
            .send((result.map_err(|_| Error::Unavailable), write))
            .is_err()
        {
            eprintln!("Browser download action receiver closed");
        }
    })
    .map_err(|_| Error::Unavailable)?;
    let (result, write) = receive.await.map_err(|_| Error::Unavailable)?;
    // A fast removal must not leave a late link write behind.
    if let Some(write) = write {
        write.await.map_err(|_| Error::Unavailable)?;
    }
    result
}

fn execute(id: &str, action: Action) -> windows::core::Result<()> {
    // Take the record out before COM calls: synchronous StateChanged callbacks must not reborrow it.
    let Some(mut item) = TRANSFERS.with_borrow_mut(|items| items.remove(id)) else {
        return if matches!(action, Action::Remove) {
            Ok(())
        } else {
            Err(windows::core::Error::from_hresult(
                windows::Win32::Foundation::E_FAIL,
            ))
        };
    };
    let result = perform(&mut item, action);
    if matches!(action, Action::Remove) && result.is_err() && disconnected::can_forget(&item) {
        return Ok(());
    }
    if !matches!(action, Action::Remove) || result.is_err() {
        TRANSFERS.with_borrow_mut(|items| items.insert(id.into(), item));
    }
    result
}

fn perform(item: &mut Transfer, action: Action) -> windows::core::Result<()> {
    // SAFETY: Called on the owning COM apartment with a live, retained download operation and deferral.
    unsafe {
        if matches!(action, Action::Remove) {
            if item.preview.is_none() && item.lease.is_none() {
                return Ok(());
            }
            if let Some((args, deferral)) = &item.pending {
                args.SetCancel(true)?;
                deferral.Complete()?;
                item.pending = None;
            } else if item.snapshot.status != Status::Completed {
                item.operation.Cancel()?;
            }
            return Ok(());
        }
        if let Some((_, deferral)) = &item.pending {
            if !matches!(action, Action::Toggle | Action::Resume | Action::Retry) {
                return Err(windows::core::Error::from_hresult(
                    windows::Win32::Foundation::E_INVALIDARG,
                ));
            }
            deferral.Complete()?;
            item.pending = None;
            item.snapshot.awaiting_confirmation = false;
            return Ok(());
        }
        if matches!(action, Action::Pause)
            || matches!(action, Action::Toggle) && item.snapshot.status == Status::Downloading
        {
            if item.snapshot.status == Status::Downloading {
                item.operation.Pause()?;
            }
            item.paused_by_user = true;
            Ok(())
        } else if matches!(action, Action::AutoRetry) {
            refresh(item)?;
            if item.snapshot.retryable {
                item.operation.Resume()?;
            }
            Ok(())
        } else if item.snapshot.can_resume {
            item.operation.Resume()?;
            item.paused_by_user = false;
            Ok(())
        } else {
            Err(windows::core::Error::from_hresult(
                windows::Win32::Foundation::E_FAIL,
            ))
        }
    }
}

//! Hold the original response until the worker has matched a second response's
//! headers. A single-use URL or a session-specific response can still fall back.
use super::{
    backend::{
        self,
        http::{Source, Stream},
    },
    emit, observe, publish, Action, Engine, Snapshot, Status, Transfer, TRANSFERS,
};
use tauri::AppHandle;
use tokio_util::sync::CancellationToken;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2Deferral, ICoreWebView2DownloadOperation, ICoreWebView2DownloadStartingEventArgs,
};
use windows::core::{Result, HSTRING};

pub(super) struct Pending {
    source: Source,
    original: ICoreWebView2DownloadOperation,
    args: ICoreWebView2DownloadStartingEventArgs,
    deferral: ICoreWebView2Deferral,
    opening: Option<CancellationToken>,
}

impl Pending {
    pub(super) fn reserve(
        source: Source,
        original: &ICoreWebView2DownloadOperation,
        args: &ICoreWebView2DownloadStartingEventArgs,
    ) -> Result<Option<Self>> {
        // SAFETY: Only DownloadStarting calls this on its owning apartment. The deferral
        // blocks finalization, but only Pause stops WebView2 receiving the whole body.
        unsafe {
            if original.Pause().is_err() {
                return Ok(None);
            }
            let Ok(deferral) = args.GetDeferral() else {
                original.Resume()?;
                return Ok(None);
            };
            Ok(Some(Self {
                source,
                original: original.clone(),
                args: args.clone(),
                deferral,
                opening: None,
            }))
        }
    }

    pub(super) fn open(&mut self, app: &AppHandle, snapshot: &Snapshot) {
        if self.opening.is_some()
            || snapshot.awaiting_confirmation
            || snapshot.status != Status::Downloading
        {
            return;
        }
        let stop = CancellationToken::new();
        self.opening = Some(stop.clone());
        let source = self.source.clone();
        let app = app.clone();
        let id = snapshot.id.clone();
        tauri::async_runtime::spawn(async move {
            let result = tokio::select! {
                biased;
                _ = stop.cancelled() => return,
                result = source.open(0) => result,
            };
            let events = app.clone();
            if app
                .run_on_main_thread(move || {
                    if !stop.is_cancelled() {
                        settle(&events, id, result.ok());
                    }
                })
                .is_err()
            {
                eprintln!("Browser download handoff receiver closed");
            }
        });
    }

    pub(super) fn control(&mut self, snapshot: &mut Snapshot, action: Action) -> Result<()> {
        match action {
            Action::Remove => return self.cancel(),
            Action::Pause => self.pause(snapshot),
            Action::Toggle if snapshot.status == Status::Downloading => self.pause(snapshot),
            Action::Toggle | Action::Resume | Action::Retry => {
                snapshot.awaiting_confirmation = false;
                snapshot.status = Status::Downloading;
            }
            _ => {}
        }
        Ok(())
    }

    fn pause(&mut self, snapshot: &mut Snapshot) {
        self.stop_opening();
        snapshot.status = Status::Paused;
    }

    pub(super) fn stop_opening(&mut self) {
        if let Some(stop) = self.opening.take() {
            stop.cancel();
        }
    }

    fn cancel(&self) -> Result<()> {
        // SAFETY: The event is still deferred on the originating WebView2 apartment.
        unsafe {
            self.args.SetCancel(true)?;
            self.deferral.Complete()
        }
    }

    fn finish(&self, app: &AppHandle, item: &Transfer, stream: Option<Stream>) -> Result<Engine> {
        if let Some(stream) = stream {
            self.cancel()?;
            return Ok(Engine::Backend(backend::Handle::start(
                app.clone(),
                &item.snapshot,
                item.path.clone(),
                stream,
            )));
        }
        // The original request was not replayable. Keep its response, not a login
        // page, a redirect, or bytes from a different version of the resource.
        // SAFETY: The map is unborrowed while WebView2 runs callbacks on this apartment.
        unsafe {
            self.args
                .SetResultFilePath(&HSTRING::from(item.path.as_os_str()))?;
            self.args.SetHandled(false)?;
            observe(&self.original, app, &item.snapshot.id)?;
            self.deferral.Complete()?;
            self.original.Resume()?;
        }
        Ok(Engine::Browser(self.original.clone()))
    }
}

impl Drop for Pending {
    fn drop(&mut self) {
        self.stop_opening();
    }
}

fn settle(app: &AppHandle, id: String, stream: Option<Stream>) {
    // Cancelling the original or releasing the deferral can invoke COM callbacks synchronously.
    let Some(mut item) = TRANSFERS.with_borrow_mut(|items| items.remove(&id)) else {
        return;
    };
    let Engine::Preparing(pending) = &item.engine else {
        TRANSFERS.with_borrow_mut(|items| items.insert(id, item));
        return;
    };
    if item.lease.is_none() {
        TRANSFERS.with_borrow_mut(|items| items.insert(id, item));
        return;
    }
    match pending.finish(app, &item, stream) {
        Ok(engine) => {
            if matches!(engine, Engine::Backend(_)) {
                item.lease = None;
            }
            item.engine = engine;
            TRANSFERS.with_borrow_mut(|items| items.insert(id.clone(), item));
            if let Err(error) = publish(app, &id) {
                eprintln!("Browser download fallback refresh failed: {error}");
            }
        }
        Err(error) => {
            eprintln!("Browser download handoff failed: {error}");
            if let Err(error) = pending.cancel() {
                eprintln!("Browser download cancellation failed: {error}");
            }
            item.lease = None;
            item.snapshot.status = Status::Failed;
            item.snapshot.can_resume = false;
            item.snapshot.sequence += 1;
            let snapshot = item.snapshot.clone();
            TRANSFERS.with_borrow_mut(|items| items.insert(id, item));
            emit(app, "browser-download", snapshot);
        }
    }
}

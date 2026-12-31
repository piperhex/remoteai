//! A single host worker publishes committed download changes to live views. Each view has
//! its own lease identity and private output, while disk and engine reads are shared.
use super::{
    model::{DownloadError, Result},
    sessions::{self, Presence},
    DownloadFileAction as Action, DownloadFileState,
};
use crate::{
    codex_gui::web::{self, Observer},
    provider_browser::downloads,
};
use futures_util::FutureExt;
use serde::Serialize;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, Webview};
use tokio::sync::Notify;
use tokio_util::sync::CancellationToken;

const EVENT: &str = "download-snapshot";
const COALESCE: Duration = Duration::from_millis(100);

#[derive(Default)]
pub(super) struct Hub {
    state: Mutex<Registry>,
    changed: Notify,
}

#[derive(Default)]
struct Registry {
    running: bool,
    views: HashMap<Option<String>, View>,
}

#[derive(Clone)]
struct Target {
    observer: Observer,
    client: String,
    watch: String,
    stop: CancellationToken,
    presence: Arc<Presence>,
}

struct View(Target);

impl Drop for View {
    fn drop(&mut self) {
        self.0.stop.cancel();
        self.0.presence.detach();
    }
}

impl Hub {
    pub(super) fn presence(&self, client: &str) -> Option<Arc<Presence>> {
        let state = self.state.lock().ok()?;
        state
            .views
            .values()
            .find(|view| view.0.client == client)
            .map(|view| view.0.presence.clone())
    }

    fn remove(&self, key: &Option<String>, watch: &str) {
        if let Ok(mut state) = self.state.lock() {
            if state
                .views
                .get(key)
                .is_some_and(|view| view.0.watch == watch)
            {
                state.views.remove(key);
                self.changed.notify_one();
            }
        }
    }

    fn add(&self, target: Target) -> Result<bool> {
        let mut state = self.state.lock().map_err(|_| DownloadError::Storage)?;
        let key = target.observer.connection_id();
        if target.observer.is_cancelled() {
            return Err(DownloadError::Invalid);
        }
        state.views.insert(key, View(target));
        self.changed.notify_one();
        Ok(!std::mem::replace(&mut state.running, true))
    }

    fn targets(&self) -> Option<Vec<Target>> {
        let mut state = self.state.lock().ok()?;
        if state.views.is_empty() {
            state.running = false;
            return None;
        }
        Some(state.views.values().map(|view| view.0.clone()).collect())
    }
}

pub(super) fn changes(request: &Action) -> bool {
    match request {
        Action::Owned { request, .. } => changes(request),
        Action::Session { operation, .. } => {
            !matches!(operation, sessions::Operation::Snapshot { .. })
        }
        Action::Put { .. }
        | Action::Reset { .. }
        | Action::ImportBegin { .. }
        | Action::ImportEnd { .. }
        | Action::BeginLegacy { .. }
        | Action::Legacy { .. }
        | Action::StartBulk { .. }
        | Action::Remove { .. } => true,
        _ => false,
    }
}

pub(crate) fn changed(app: &AppHandle) {
    if let Some(files) = app.try_state::<DownloadFileState>() {
        files.1.changed.notify_one();
    }
}

#[tauri::command]
pub(crate) async fn set_download_watch(
    webview: Webview,
    client: String,
    watch_id: String,
    enabled: bool,
) -> std::result::Result<(), String> {
    if webview.label() != "main" || webview.window().label() != "main" {
        return Err(DownloadError::Invalid.to_string());
    }
    subscribe(
        webview.app_handle().clone(),
        client,
        watch_id,
        enabled,
        None,
    )
    .await
}

pub(crate) async fn subscribe(
    app: AppHandle,
    client: String,
    watch: String,
    enabled: bool,
    connection_id: Option<String>,
) -> std::result::Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        sessions::validate_client(&client)?;
        sessions::validate_client(&watch)?;
        let observer = web::observer(&app, connection_id.as_deref()).map_err(|_| DownloadError::Invalid)?;
        let key = observer.connection_id();
        let files = app.state::<DownloadFileState>();
        if !enabled {
            files.1.remove(&key, &watch);
            return Ok(());
        }
        let stop = CancellationToken::new();
        let start = files.1.add(Target {
            observer: observer.clone(), client, watch: watch.clone(),
            stop: stop.clone(), presence: Arc::default(),
        })?;
        if start {
            tauri::async_runtime::spawn(run(app.clone()));
        }
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::select! {
                _ = stop.cancelled() => {}
                _ = observer.cancelled() => handle.state::<DownloadFileState>().1.remove(&key, &watch),
            }
        });
        Ok::<_, DownloadError>(())
    }).await.map_err(|_| DownloadError::Storage.to_string())?.map_err(|error| error.to_string())
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Update<'a> {
    watch_id: &'a str,
    snapshot: &'a sessions::Snapshot,
    browsers: Option<&'a [downloads::Snapshot]>,
}

async fn run(app: AppHandle) {
    let files = app.state::<DownloadFileState>();
    loop {
        // Include all changes up to the start of this read. A concurrent change still wakes us.
        files.1.changed.notified().now_or_never();
        let Some(targets) = files.1.targets() else {
            break;
        };
        let browsers = downloads::hosted_list(&app).await.ok();
        let handle = app.clone();
        let result =
            tauri::async_runtime::spawn_blocking(move || publish(&handle, targets, browsers)).await;
        let next = match result {
            Ok(Ok(expires)) => expires,
            _ => {
                eprintln!("Could not publish the download snapshot");
                None
            }
        };
        if let Some(next) = next {
            tokio::select! {
                _ = files.1.changed.notified() => {}
                _ = tokio::time::sleep_until(next.into()) => {}
            }
        } else {
            files.1.changed.notified().await;
        }
        // Coalesce bursts of committed blocks. No timer runs while the view is idle.
        tokio::time::sleep(COALESCE).await;
    }
}

fn publish(
    app: &AppHandle,
    targets: Vec<Target>,
    browsers: Option<Vec<downloads::Snapshot>>,
) -> Result<Option<Instant>> {
    let files = app.state::<DownloadFileState>();
    let presences = targets
        .iter()
        .map(|target| (target.client.clone(), target.presence.clone()))
        .collect();
    let mut batch = sessions::batch(&files, &super::root(app)?, &presences)?;
    for target in targets {
        if target.stop.is_cancelled() || target.observer.is_cancelled() {
            continue;
        }
        let update = Update {
            watch_id: &target.watch,
            snapshot: batch.for_view(&target.client),
            browsers: browsers.as_deref(),
        };
        if target.observer.send(app, EVENT, update).is_err() {
            files
                .1
                .remove(&target.observer.connection_id(), &target.watch);
        }
    }
    Ok(batch.expires)
}

use super::{Error, Result};
use serde::Deserialize;
use std::sync::{Arc, Condvar, Mutex};
use tauri::{AppHandle, Manager, Runtime};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct OAuthClient {
    pub(super) client_id: String,
    pub(super) client_secret: String,
}

#[derive(Default)]
struct Snapshot {
    generation: u64,
    status: FetchStatus,
}

#[derive(Default)]
enum FetchStatus {
    #[default]
    Loading,
    Available(Arc<OAuthClient>),
    Unavailable,
}

#[derive(Default)]
struct SettingsCache {
    snapshot: Mutex<Snapshot>,
    ready: Condvar,
}

impl SettingsCache {
    fn begin(&self) -> Result<u64> {
        let mut current = self.snapshot.lock().map_err(|_| Error::Busy)?;
        current.generation += 1;
        current.status = FetchStatus::Loading;
        Ok(current.generation)
    }

    fn finish(
        &self,
        generation: u64,
        result: Result<Arc<OAuthClient>>,
    ) -> Result<Arc<OAuthClient>> {
        let mut current = self.snapshot.lock().map_err(|_| Error::Busy)?;
        // An earlier startup or add request can finish after a later configuration change.
        if generation == current.generation {
            current.status = match &result {
                Ok(pair) => FetchStatus::Available(Arc::clone(pair)),
                Err(_) => FetchStatus::Unavailable,
            };
            self.ready.notify_all();
        }
        result
    }

    fn current(&self) -> Result<Arc<OAuthClient>> {
        let current = self.snapshot.lock().map_err(|_| Error::Busy)?;
        let current = self
            .ready
            .wait_while(current, |state| {
                matches!(state.status, FetchStatus::Loading)
            })
            .map_err(|_| Error::Busy)?;
        match &current.status {
            FetchStatus::Available(pair) => Ok(Arc::clone(pair)),
            _ => Err(Error::Network),
        }
    }
}

fn fetch<R: Runtime>(app: &AppHandle<R>, generation: u64) -> Result<Arc<OAuthClient>> {
    let result =
        crate::cloud::load_public_settings::<_, OAuthClient>(app, "/antigravity/oauth-client")
            .ok()
            .filter(|pair| {
                !pair.client_id.trim().is_empty() && !pair.client_secret.trim().is_empty()
            })
            .map(Arc::new)
            .ok_or(Error::Network);
    app.state::<SettingsCache>().finish(generation, result)
}

pub(crate) fn setup<R: Runtime>(app: &AppHandle<R>) {
    app.manage(SettingsCache::default());
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(error) = fetch(&app, 0) {
            eprintln!("Antigravity OAuth settings unavailable at startup: {error}");
        }
    });
}

pub(super) fn reload<R: Runtime>(app: &AppHandle<R>) -> Result<Arc<OAuthClient>> {
    let generation = app.state::<SettingsCache>().begin()?;
    fetch(app, generation)
}

pub(super) fn current<R: Runtime>(app: &AppHandle<R>) -> Result<Arc<OAuthClient>> {
    app.state::<SettingsCache>().current()
}

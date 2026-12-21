//! Device-only AgentHub preferences. Nothing is synchronized to the account or other PCs.
mod discovery;
mod policy;
mod servers;

pub(super) use discovery::tcp_binding;
pub(super) use discovery::Discovery;
use discovery::{Plan, Report};
pub(super) use policy::TcpSources;
pub(super) use servers::Servers;

use crate::native_rtc::RtcFilter;
use csw_chat_connectivity::LocalCandidate;
use policy::{Change, Paths, Settings};
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Manager, Runtime, Webview};

const FILE_NAME: &str = "agent-hub-p2p.json";
const UNAVAILABLE: &str = "PATH_UNAVAILABLE";
static SETTINGS_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, thiserror::Error)]
pub(crate) enum Error {
    #[error("invalid candidate preferences")]
    Invalid,
    #[error("candidate preferences unavailable")]
    Unavailable,
    #[error("direct path disabled")]
    Disabled,
}

type Result<T> = std::result::Result<T, Error>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Snapshot {
    settings: Settings,
    // A failed adapter query must not erase saved rules or prevent users from changing protocols.
    candidates: Option<Vec<LocalCandidate>>,
}

fn load(path: &Path) -> Result<Settings> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(Settings::default())
        }
        Err(_) => return Err(Error::Unavailable),
    };
    let settings: Settings = serde_json::from_slice(&bytes).map_err(|_| Error::Invalid)?;
    settings.validate()?;
    Ok(settings)
}

fn save(path: &Path, change: Change) -> Result<Settings> {
    let _guard = SETTINGS_LOCK.lock().map_err(|_| Error::Unavailable)?;
    let mut settings = load(path)?;
    settings.apply(change)?;
    let json = serde_json::to_value(&settings).map_err(|_| Error::Invalid)?;
    crate::storage::write_json_atomic(path, &json).map_err(|_| Error::Unavailable)?;
    Ok(settings)
}

/// Retain only the location, never a stale preference snapshot or the whole app handle.
#[derive(Clone)]
pub(crate) struct Store(Option<PathBuf>);

impl Store {
    #[cfg(test)]
    pub(crate) fn at(path: PathBuf) -> Self {
        Self(Some(path))
    }

    pub(crate) fn new<R: Runtime>(app: &AppHandle<R>) -> Self {
        Self(
            app.path()
                .app_data_dir()
                .ok()
                .map(|dir| dir.join(FILE_NAME)),
        )
    }

    pub(crate) fn read(&self) -> Result<Settings> {
        load(self.0.as_deref().ok_or(Error::Unavailable)?)
    }

    pub(crate) async fn rtc_filter(self) -> std::result::Result<RtcFilter, String> {
        self.run(|path| load(path)?.rtc_filter()).await
    }

    async fn run<T: Send + 'static>(
        self,
        work: impl FnOnce(&Path) -> Result<T> + Send + 'static,
    ) -> std::result::Result<T, String> {
        tauri::async_runtime::spawn_blocking(move || work(&self.0.ok_or(Error::Unavailable)?))
            .await
            .map_err(|_| UNAVAILABLE)?
            .map_err(|_| UNAVAILABLE.into())
    }
}

pub(crate) async fn read(app: AppHandle) -> std::result::Result<Snapshot, String> {
    Store::new(&app)
        .run(|path| {
            Ok(Snapshot {
                settings: load(path)?,
                candidates: csw_chat_connectivity::local_candidates().ok(),
            })
        })
        .await
}

pub(crate) async fn mappings(app: AppHandle) -> std::result::Result<Report, String> {
    let host = app.clone();
    let plan = Store::new(&app)
        .run(move |path| {
            let settings = load(path)?;
            let tcp = host
                .try_state::<super::tcp::State>()
                .ok_or(Error::Unavailable)?;
            let servers = match tcp.discovery_servers().map_err(|_| Error::Unavailable)? {
                Some(servers) => servers,
                None => {
                    let cloud =
                        crate::storage::read_app_settings(&host).map_err(|_| Error::Unavailable)?;
                    Servers::legacy(cloud.cloud_base_url.as_deref()).unwrap_or_default()
                }
            };
            let sources = csw_chat_connectivity::local_candidates()
                .unwrap_or_default()
                .into_iter()
                .filter(|candidate| !candidate.ice_only)
                .map(|candidate| candidate.ip);
            Ok(Plan::new(settings, servers, sources))
        })
        .await?;
    let discovery = app.try_state::<Discovery>().ok_or(UNAVAILABLE)?;
    Ok(discovery.lookup(plan).await)
}

pub(crate) async fn update(
    app: AppHandle,
    change: Change,
) -> std::result::Result<Settings, String> {
    Store::new(&app).run(move |path| save(path, change)).await
}

pub(crate) async fn paths(app: AppHandle) -> std::result::Result<Paths, String> {
    Store::new(&app).run(|path| Ok(load(path)?.paths())).await
}

fn authorize(window: &Webview) -> std::result::Result<(), String> {
    if window.label() != "main" {
        return Err(UNAVAILABLE.into());
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn agent_hub_p2p_settings(
    window: Webview,
    app: AppHandle,
) -> std::result::Result<Snapshot, String> {
    authorize(&window)?;
    read(app).await
}

#[tauri::command]
pub(crate) async fn agent_hub_p2p_mappings(
    window: Webview,
    app: AppHandle,
) -> std::result::Result<Report, String> {
    authorize(&window)?;
    mappings(app).await
}

#[tauri::command]
pub(crate) async fn change_agent_hub_p2p(
    window: Webview,
    app: AppHandle,
    change: Change,
) -> std::result::Result<Settings, String> {
    authorize(&window)?;
    update(app, change).await
}

#[tauri::command]
pub(crate) async fn agent_hub_p2p_paths(
    window: Webview,
    app: AppHandle,
) -> std::result::Result<Paths, String> {
    authorize(&window)?;
    paths(app).await
}

#[cfg(test)]
mod tests;

//! Independent, local-only preferences. A stale account or LAN settings write must never reset them.
use crate::{codex_config, storage};
use serde::{Deserialize, Serialize};
use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard},
};
use tauri::{AppHandle, Manager, Runtime};
use toml_edit::{value, DocumentMut, Item};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Scope {
    AgentHub,
    Local,
}

const READ_ERROR: &str = "client.workspaceActions.couldNotLoadSettingsPleaseTryAgain";
const WRITE_ERROR: &str = "client.configEditor.couldNotSavePleaseTryAgain";
pub(crate) const DEFAULT_IDLE_MINUTES: u16 = 5;
const IDLE_FILE: &str = "agent-hub-websocket-idle-minutes.json";
const INVALID_IDLE: &str = "client.proxyWebSocket.idleInvalid";

/// Serialize read-modify-write with both provider generators, including account switches.
pub(crate) fn config_guard() -> Result<MutexGuard<'static, ()>, String> {
    static GUARD: Mutex<()> = Mutex::new(());
    GUARD.lock().map_err(|_| WRITE_ERROR.to_owned())
}

impl Scope {
    fn file(self) -> &'static str {
        match self {
            Self::AgentHub => "agent-hub-websockets.json",
            Self::Local => "local-proxy-websockets.json",
        }
    }

    fn provider(self) -> &'static str {
        match self {
            Self::AgentHub => crate::codex_gui::GUI_PROVIDER_ID,
            Self::Local => codex_config::LOCAL_PROXY_PROVIDER_ID,
        }
    }

    fn configs<R: Runtime>(self, app: &AppHandle<R>) -> Result<Vec<PathBuf>, String> {
        if self == Self::AgentHub {
            return Ok(vec![crate::codex_home::gui_home(app)?.join("config.toml")]);
        }
        if !crate::claude_code::should_write_codex_for_app(app)? {
            return Ok(Vec::new());
        }
        let paths = storage::resolve_enabled_paths(app)?;
        if !storage::try_read_state(paths.first().ok_or(READ_ERROR)?)?.local_proxy_enabled {
            return Ok(Vec::new());
        }
        Ok(paths
            .into_iter()
            .map(|paths| paths.current_config)
            .collect())
    }
}

fn read(path: &Path) -> Result<bool, String> {
    match fs::read(path) {
        Ok(data) => serde_json::from_slice(&data).map_err(|_| READ_ERROR.to_owned()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(true),
        Err(_) => Err(READ_ERROR.to_owned()),
    }
}

fn location<R: Runtime>(app: &AppHandle<R>, scope: Scope) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join(scope.file()))
        .map_err(|_| READ_ERROR.to_owned())
}

pub(crate) fn local_enabled(paths: &storage::Paths) -> Result<bool, String> {
    read(&paths.state_file.with_file_name(Scope::Local.file()))
}

pub(crate) fn gui_enabled<R: Runtime>(app: &AppHandle<R>) -> Result<bool, String> {
    read(&location(app, Scope::AgentHub)?)
}

fn validate_minutes(minutes: u16) -> Result<u16, String> {
    if (1..=60).contains(&minutes) {
        Ok(minutes)
    } else {
        Err(INVALID_IDLE.into())
    }
}

#[tauri::command]
pub(crate) async fn agent_hub_websocket_idle_minutes<R: Runtime>(
    app: AppHandle<R>,
) -> Result<u16, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = config_guard().map_err(|_| READ_ERROR)?;
        let path = location(&app, Scope::AgentHub)?.with_file_name(IDLE_FILE);
        match fs::read(path) {
            Ok(data) => validate_minutes(serde_json::from_slice(&data).map_err(|_| READ_ERROR)?),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(DEFAULT_IDLE_MINUTES),
            Err(_) => Err(READ_ERROR.into()),
        }
    })
    .await
    .map_err(|_| READ_ERROR.to_owned())?
}

#[tauri::command]
pub(crate) async fn set_agent_hub_websocket_idle_minutes<R: Runtime>(
    app: AppHandle<R>,
    minutes: u16,
) -> Result<u16, String> {
    validate_minutes(minutes)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = config_guard()?;
        let path = location(&app, Scope::AgentHub)?;
        if !read(&path)? {
            return Err(WRITE_ERROR.into());
        }
        storage::write_json_atomic(&path.with_file_name(IDLE_FILE), &minutes.into())
            .map_err(|_| WRITE_ERROR)?;
        Ok(minutes)
    })
    .await
    .map_err(|_| WRITE_ERROR.to_owned())?
}

pub(super) fn enabled<R: Runtime>(app: &AppHandle<R>, origin: super::RequestOrigin) -> bool {
    let scope = match origin {
        super::RequestOrigin::Gui => Scope::AgentHub,
        super::RequestOrigin::External => Scope::Local,
    };
    location(app, scope)
        .and_then(|path| read(&path))
        .unwrap_or(false)
}

struct Edit {
    path: PathBuf,
    before: String,
    after: String,
}

fn prepare(path: PathBuf, scope: Scope, enabled: bool) -> Result<Option<Edit>, String> {
    let before = match fs::read_to_string(&path) {
        Ok(text) => text,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(READ_ERROR.to_owned()),
    };
    let mut doc = before.parse::<DocumentMut>().map_err(|_| WRITE_ERROR)?;
    let Some(provider) = doc
        .get_mut("model_providers")
        .and_then(|table| table.get_mut(scope.provider()))
        .and_then(Item::as_table_like_mut)
    else {
        // First startup will create the managed provider from the saved preference.
        return Ok(None);
    };
    if scope == Scope::Local
        && provider.get("base_url").and_then(Item::as_str)
            != Some(codex_config::LOCAL_PROXY_BASE_URL)
    {
        // The direct-official compatibility provider shares this ID when the proxy is stopped.
        return Ok(None);
    }
    provider.insert("supports_websockets", value(enabled));
    Ok(Some(Edit {
        path,
        before,
        after: doc.to_string(),
    }))
}

fn commit(path: &Path, configs: Vec<PathBuf>, scope: Scope, enabled: bool) -> Result<bool, String> {
    let edits = configs
        .into_iter()
        .filter_map(|path| prepare(path, scope, enabled).transpose())
        .collect::<Result<Vec<_>, _>>()?;
    let mut applied = 0;
    let result = edits
        .iter()
        .try_for_each(|edit| {
            storage::write_text_if_changed(&edit.path, &edit.after)?;
            applied += 1;
            Ok::<_, String>(())
        })
        .and_then(|()| storage::write_json_atomic(path, &enabled.into()));
    if result.is_err() {
        for edit in edits[..applied].iter().rev() {
            if storage::write_text_if_changed(&edit.path, &edit.before).is_err() {
                eprintln!("Could not restore the previous Codex transport setting");
            }
        }
        return Err(WRITE_ERROR.to_owned());
    }
    Ok(enabled)
}

#[tauri::command]
pub(crate) async fn proxy_websockets<R: Runtime>(
    app: AppHandle<R>,
    scope: Scope,
) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = config_guard().map_err(|_| READ_ERROR)?;
        read(&location(&app, scope)?)
    })
    .await
    .map_err(|_| READ_ERROR.to_owned())?
}

#[tauri::command]
pub(crate) async fn set_proxy_websockets<R: Runtime>(
    app: AppHandle<R>,
    scope: Scope,
    enabled: bool,
) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = config_guard()?;
        let configs = scope.configs(&app).map_err(|_| WRITE_ERROR)?;
        commit(&location(&app, scope)?, configs, scope, enabled)
    })
    .await
    .map_err(|_| WRITE_ERROR.to_owned())?
}

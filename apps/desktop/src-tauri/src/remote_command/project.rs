//! A project belongs to one other desktop. Its path is never resolved by the agent machine.
mod mcp;

use super::{state, RemoteError, Result};
use crate::cloud::{project_identity, GuiCloudIdentity};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{fs, path::Path};
use tauri::{AppHandle, Runtime, Webview};
use uuid::Uuid;

pub(super) const HELPER_ARGUMENT: &str = "--remote-project-mcp=";
pub(super) const ROUTE: &str = "/api/v1/agent-project";
pub(super) const MAX_BYTES: u64 = 1024 * 1024;
pub(crate) const PREFIX: &str = "remoteai-project://";
const UNAVAILABLE: &str = "client.cliGui.projectUnavailable";

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Target {
    identity: GuiCloudIdentity,
    device_id: Uuid,
    cwd: String,
}

#[derive(Deserialize, Serialize)]
struct Grant {
    target: Target,
    home: String,
    generation: String,
    #[serde(default)]
    read_only: bool,
    #[serde(default)]
    codex: bool,
}

/// Private worker launch metadata. Never accept a command, server, or credential from a renderer.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Launch {
    pub(crate) command: String,
    pub(crate) argument: String,
}

pub(crate) fn split(value: &str) -> Result<(Uuid, &str)> {
    let (device, cwd) = value
        .strip_prefix(PREFIX)
        .and_then(|value| value.split_once('/'))
        .ok_or(RemoteError::InvalidRequest)?;
    let id = Uuid::parse_str(device).map_err(|_| RemoteError::InvalidRequest)?;
    let drive = cwd.as_bytes();
    let absolute = (cwd.starts_with('/') && !cwd.starts_with("//"))
        || matches!(drive, [b'a'..=b'z' | b'A'..=b'Z', b':', b'/' | b'\\', ..]);
    if id.is_nil()
        || id.to_string() != device
        || !absolute
        || cwd.len() > 4096
        || cwd.chars().any(char::is_control)
        || cwd
            .split(['/', '\\'])
            .any(|part| part == ".." || part == ".")
    {
        return Err(RemoteError::InvalidRequest);
    }
    Ok((id, cwd))
}

fn source<R: Runtime>(app: &AppHandle<R>) -> Result<(String, state::Record)> {
    let home = crate::codex_home::gui_home(app).map_err(|_| RemoteError::Storage)?;
    let id = state::home_id(&home);
    let record = state::read(&super::root()?, &id)?
        .filter(|record| record.enabled)
        .ok_or(RemoteError::Disabled)?;
    if !super::install::configured(&home, true)? {
        return Err(RemoteError::Disabled);
    }
    Ok((id, record))
}

fn generation(token: &str) -> String {
    format!("{:x}", Sha256::digest(token.as_bytes()))
}

pub(crate) fn launch<R: Runtime>(
    app: &AppHandle<R>,
    value: &str,
    read_only: bool,
) -> Result<Launch> {
    helper(create(app, value, read_only, false)?)
}

/// A Codex thread can change access between turns. The desktop checks each call against the active turn.
pub(crate) fn create_codex<R: Runtime>(app: &AppHandle<R>, value: &str) -> Result<Uuid> {
    create(app, value, false, true)
}

fn create<R: Runtime>(
    app: &AppHandle<R>,
    value: &str,
    read_only: bool,
    codex: bool,
) -> Result<Uuid> {
    let (device_id, cwd) = split(value)?;
    let (identity, current) = project_identity(app).map_err(|_| RemoteError::Authentication)?;
    if device_id.to_string() == current {
        return Err(RemoteError::Denied);
    }
    let (home, record) = source(app)?;
    let grant = Grant {
        target: Target {
            identity,
            device_id,
            cwd: cwd.to_owned(),
        },
        home,
        generation: generation(&record.token),
        read_only,
        codex,
    };
    let id = Uuid::new_v4();
    let folder = super::root()?.join("projects");
    fs::create_dir_all(&folder).map_err(|_| RemoteError::Storage)?;
    state::write(&folder.join(format!("{id}.json")), &grant)?;
    Ok(id)
}

pub(crate) fn codex_helper<R: Runtime>(app: &AppHandle<R>, id: Uuid, key: &str) -> Result<Launch> {
    let grant = read(&super::root()?, id)?;
    let (device, path) = split(key)?;
    let (identity, current) = project_identity(app).map_err(|_| RemoteError::Authentication)?;
    let (home, record) = source(app)?;
    if !grant.codex
        || grant.home != home
        || grant.generation != generation(&record.token)
        || grant.target.device_id != device
        || grant.target.cwd != path
        || current == device.to_string()
        || !matches_identity(&identity, &grant.target.identity)
    {
        return Err(RemoteError::Denied);
    }
    helper(id)
}

fn helper(id: Uuid) -> Result<Launch> {
    Ok(Launch {
        command: std::env::current_exe()
            .map_err(|_| RemoteError::Storage)?
            .to_string_lossy()
            .into_owned(),
        argument: format!("{HELPER_ARGUMENT}{id}"),
    })
}

fn read(root: &Path, id: Uuid) -> Result<Grant> {
    let path = root.join("projects").join(format!("{id}.json"));
    let bytes = fs::read(path).map_err(|_| RemoteError::Denied)?;
    serde_json::from_slice(&bytes).map_err(|_| RemoteError::Storage)
}

fn matches_identity(a: &GuiCloudIdentity, b: &GuiCloudIdentity) -> bool {
    a.user_id == b.user_id && a.base_url == b.base_url
}

/// The outer authenticated chat connection supplies account isolation. Recheck the native
/// installation and plugin on both sides, including after a logout or plugin change.
#[tauri::command]
pub(crate) async fn agent_project_identity(
    window: Webview,
    app: AppHandle,
    expected: Option<String>,
) -> std::result::Result<GuiCloudIdentity, String> {
    if window.label() != "main" {
        return Err(UNAVAILABLE.into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let (identity, current) = project_identity(&app).map_err(|_| UNAVAILABLE)?;
        if let Some(id) = expected {
            if current != id {
                return Err(UNAVAILABLE.into());
            }
            state::incoming(&super::root().map_err(|_| UNAVAILABLE)?).map_err(|_| UNAVAILABLE)?;
        } else {
            source(&app).map_err(|_| UNAVAILABLE)?;
        }
        Ok(identity)
    })
    .await
    .map_err(|_| UNAVAILABLE)?
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Tool {
    target: Target,
    session: Uuid,
    name: String,
    arguments: Value,
}

#[tauri::command]
pub(crate) async fn agent_project_tool(
    app: AppHandle,
    window: Webview,
    request: Tool,
) -> std::result::Result<Value, String> {
    if window.label() != "main" {
        return Err(UNAVAILABLE.into());
    }
    tauri::async_runtime::spawn_blocking(move || execute(&app, request))
        .await
        .map_err(|_| UNAVAILABLE)?
}

fn execute(app: &AppHandle, request: Tool) -> std::result::Result<Value, String> {
    let (identity, current) = project_identity(app).map_err(|_| UNAVAILABLE)?;
    if current != request.target.device_id.to_string()
        || !matches_identity(&identity, &request.target.identity)
        || request.target.cwd.len() > 4096
        || !Path::new(&request.target.cwd).is_absolute()
        || !request.arguments.is_object()
    {
        return Err(UNAVAILABLE.into());
    }
    state::incoming(&super::root().map_err(|_| UNAVAILABLE)?).map_err(|_| UNAVAILABLE)?;
    if request.name.starts_with("browser_") {
        let home = crate::codex_home::gui_home(app).map_err(|_| UNAVAILABLE)?;
        let params = json!({"name":request.name,"arguments":request.arguments});
        return crate::chrome_plugin::project_call(&home, request.session, params);
    }
    let data = crate::codex_gui::agent_project_file(
        &request.target.cwd,
        &request.name,
        request.arguments,
    )?;
    Ok(mcp::text(false, &data))
}

pub(super) use mcp::{forward, run_helper};

#[cfg(test)]
mod tests;

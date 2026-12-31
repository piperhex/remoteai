//! Agent Hub keeps prompts and results on the authenticated chat link. Remote Command runs a
//! single-use, host-issued action. Its wire representation is inert on older PowerShell/sh hosts.
use super::{
    client,
    protocol::{
        CommandOutput, CommandRequest, ExecuteRequest, Shell, ToolRequest, MAX_CONCURRENT_COMMANDS,
    },
    state, RemoteError, Result,
};
use crate::cloud::GuiCloudIdentity;
use serde::Deserialize;
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::{ipc::Channel, AppHandle, Manager, Webview};
use uuid::Uuid;

const PREFIX: &str = "# remoteai-agent-hub-v1 run ";
const PENDING_FOR: Duration = Duration::from_secs(30);
const SETTINGS_FILE: &str = "agent-hub-local-agents.json";
const UNAVAILABLE: &str = "client.localAgent.checkConnection";
const UNKNOWN: &str = "client.localAgent.unconfirmed";
const DISABLED: &str = "client.localAgent.disabled";

struct Action {
    created: Instant,
    run: Box<dyn FnOnce(Uuid) -> Result<()> + Send>,
}

/// The associated renderer callback owns the original typed operation and its live chat session.
/// Taking the callback before dispatch prevents duplicate execution, including across reconnects.
#[derive(Clone, Default)]
pub(crate) struct Actions(Arc<Mutex<HashMap<Uuid, Action>>>);

impl Actions {
    pub(super) fn reserve(
        &self,
        run: impl FnOnce(Uuid) -> Result<()> + Send + 'static,
    ) -> Result<Uuid> {
        let mut actions = self.0.lock().map_err(|_| RemoteError::Storage)?;
        actions.retain(|_, action| action.created.elapsed() < PENDING_FOR);
        if actions.len() >= MAX_CONCURRENT_COMMANDS {
            return Err(RemoteError::Busy);
        }
        let id = Uuid::new_v4();
        actions.insert(
            id,
            Action {
                created: Instant::now(),
                run: Box::new(run),
            },
        );
        Ok(id)
    }

    fn remove(&self, id: Uuid) -> Result<Option<Action>> {
        Ok(self.0.lock().map_err(|_| RemoteError::Storage)?.remove(&id))
    }

    pub(super) fn execute(&self, request: &CommandRequest) -> Result<CommandOutput> {
        let value = request
            .command
            .strip_prefix(PREFIX)
            .ok_or(RemoteError::InvalidRequest)?;
        let id = Uuid::parse_str(value).map_err(|_| RemoteError::InvalidRequest)?;
        if !matches!(request.shell, Shell::Auto) || request.cwd.is_some() || value != id.to_string()
        {
            return Err(RemoteError::InvalidRequest);
        }
        let action = self.remove(id)?.ok_or(RemoteError::Cancelled)?;
        if action.created.elapsed() >= PENDING_FOR {
            return Err(RemoteError::Cancelled);
        }
        (action.run)(id)?;
        Ok(CommandOutput {
            stdout: value.into(),
            stderr: String::new(),
            exit_code: Some(0),
            timed_out: false,
            truncated: false,
            duration_ms: 0,
        })
    }
}

pub(super) fn is_action(request: &CommandRequest) -> bool {
    request.command.starts_with(PREFIX)
}

fn authorize(window: &Webview) -> std::result::Result<(), String> {
    if window.label() != "main" {
        return Err(UNAVAILABLE.into());
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn agent_hub_stage_command(
    window: Webview,
    actions: tauri::State<'_, Actions>,
    dispatch: Channel<Uuid>,
) -> std::result::Result<Uuid, String> {
    authorize(&window)?;
    let actions = actions.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        actions.reserve(move |id| dispatch.send(id).map_err(|_| RemoteError::Cancelled))
    })
    .await
    .map_err(|_| UNAVAILABLE)?
    .map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) async fn agent_hub_discard_command(
    window: Webview,
    actions: tauri::State<'_, Actions>,
    ticket: Uuid,
) -> std::result::Result<(), String> {
    authorize(&window)?;
    let actions = actions.inner().clone();
    tauri::async_runtime::spawn_blocking(move || actions.remove(ticket).map(drop))
        .await
        .map_err(|_| UNAVAILABLE)?
        .map_err(|_| UNAVAILABLE.into())
}

fn path(app: &AppHandle) -> Result<PathBuf> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join(SETTINGS_FILE))
        .map_err(|_| RemoteError::Storage)
}

fn preference(file: &Path, enabled: Option<bool>) -> Result<bool> {
    if let Some(value) = enabled {
        crate::storage::write_json_atomic(file, &serde_json::Value::Bool(value))
            .map_err(|_| RemoteError::Storage)?;
        return Ok(value);
    }
    match fs::read(file) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| RemoteError::Storage),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(true),
        Err(_) => Err(RemoteError::Storage),
    }
}

pub(crate) async fn setting(
    app: AppHandle,
    enabled: Option<bool>,
) -> std::result::Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || preference(&path(&app)?, enabled))
        .await
        .map_err(|_| UNAVAILABLE)?
        .map_err(|_| "client.messageQueue.saveError".into())
}

#[tauri::command]
pub(crate) async fn agent_hub_local_agents(
    window: Webview,
    app: AppHandle,
    enabled: Option<bool>,
) -> std::result::Result<bool, String> {
    authorize(&window)?;
    setting(app, enabled).await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct RunRequest {
    identity: GuiCloudIdentity,
    device_id: Uuid,
    ticket: Uuid,
}

impl RunRequest {
    pub(super) fn new(identity: GuiCloudIdentity, device_id: Uuid, ticket: Uuid) -> Self {
        Self {
            identity,
            device_id,
            ticket,
        }
    }

    pub(super) fn command(&self) -> ToolRequest {
        ToolRequest::Execute {
            request: ExecuteRequest {
                device_id: self.device_id.to_string(),
                command: CommandRequest {
                    command: format!("{PREFIX}{}", self.ticket),
                    cwd: None,
                    shell: Shell::Auto,
                    timeout_seconds: PENDING_FOR.as_secs(),
                },
            },
        }
    }

    fn run(&self, app: &AppHandle) -> Result<()> {
        let file = path(app)?;
        if !preference(&file, None)? {
            return Err(RemoteError::FeatureDisabled);
        }
        let root = super::root()?;
        let home = crate::codex_home::gui_home(app).map_err(|_| RemoteError::Storage)?;
        let id = state::home_id(&home);
        let record = state::read(&root, &id)?
            .filter(|record| record.enabled)
            .ok_or(RemoteError::Disabled)?;
        if !super::install::configured(&home, true)? {
            return Err(RemoteError::Disabled);
        }
        self.dispatch(app, || {
            preference(&file, None).unwrap_or(false) && state::authorized(&root, &id, &record.token)
        })
    }

    pub(super) fn dispatch<R: tauri::Runtime>(
        &self,
        app: &AppHandle<R>,
        allowed: impl Fn() -> bool,
    ) -> Result<()> {
        let reply = client::call_as(app, self.command(), Some(&self.identity), allowed)?;
        self.check_receipt(&reply)
    }

    pub(super) fn check_receipt(&self, reply: &serde_json::Value) -> Result<()> {
        let data = &reply["data"];
        if reply["deviceId"] != self.device_id.to_string()
            || reply["error"].as_str().is_some_and(|s| !s.is_empty())
            || data["stdout"] != self.ticket.to_string()
            || data["exitCode"] != 0
            || data["timedOut"] != false
            || data["truncated"] != false
        {
            return Err(RemoteError::Timeout);
        }
        Ok(())
    }
}

pub(crate) async fn run(app: AppHandle, request: RunRequest) -> std::result::Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || request.run(&app))
        .await
        .map_err(|_| UNKNOWN)?
        .map_err(|error| {
            match error {
                RemoteError::FeatureDisabled => DISABLED,
                RemoteError::Busy => "client.remoteCommand.busy",
                RemoteError::Timeout | RemoteError::Cancelled | RemoteError::Connection => UNKNOWN,
                _ => UNAVAILABLE,
            }
            .to_owned()
        })
}

#[tauri::command]
pub(crate) async fn agent_hub_run_command(
    window: Webview,
    app: AppHandle,
    request: RunRequest,
) -> std::result::Result<(), String> {
    authorize(&window)?;
    run(app, request).await
}

#[cfg(test)]
#[path = "agent_hub_tests.rs"]
mod tests;

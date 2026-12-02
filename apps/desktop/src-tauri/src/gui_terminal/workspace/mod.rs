//! Account-owned AgentHub terminals. Each viewer reads retained output with its own cursor.
mod actions;
mod opening;
mod output;
mod protocol;
mod scripts;
#[cfg(test)]
mod tests;
mod viewports;

use super::types::{TerminalError, MAX_SESSIONS};
use crate::cloud::{push_identity_for_route, push_route, GuiCloudIdentity};
use output::Output;
pub(crate) use protocol::Request;
use serde::Serialize;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager, Window};
use tokio::sync::{OnceCell, OwnedSemaphorePermit, Semaphore};

#[derive(Debug, thiserror::Error)]
enum Error {
    #[error(transparent)]
    Shell(#[from] TerminalError),
    #[error(transparent)]
    Ssh(#[from] csw_ssh_client::Error),
    #[error(transparent)]
    Link(#[from] super::links::LinkError),
    #[error("client.ssh.closed")]
    Closed,
}
type Result<T> = std::result::Result<T, Error>;

#[derive(Default)]
pub(crate) struct Registry {
    owners: Mutex<std::collections::HashMap<Option<String>, Owner>>,
    scripts: scripts::Starts,
    device: OnceCell<String>,
}

struct Owner {
    sessions: Vec<Arc<Session>>,
    slots: Arc<Semaphore>,
}
impl Default for Owner {
    fn default() -> Self {
        Self {
            sessions: Vec::new(),
            slots: Arc::new(Semaphore::new(MAX_SESSIONS)),
        }
    }
}

struct Session {
    id: String,
    info: Value,
    project: String,
    script: Option<scripts::Key>,
    ssh: bool,
    output: Arc<Output>,
    flow: tokio::sync::Mutex<Option<actions::Lease>>,
    viewports: tokio::sync::Mutex<viewports::Viewports>,
    _slot: OwnedSemaphorePermit,
}

fn serialize(value: impl Serialize) -> Result<Value> {
    serde_json::to_value(value).map_err(|_| Error::Closed)
}

impl Registry {
    fn reserve(&self, owner: &Option<String>) -> Result<OwnedSemaphorePermit> {
        let mut owners = self.owners.lock().map_err(|_| Error::Closed)?;
        owners.retain(|_, entry| {
            !entry.sessions.is_empty() || entry.slots.available_permits() < MAX_SESSIONS
        });
        owners
            .entry(owner.clone())
            .or_default()
            .slots
            .clone()
            .try_acquire_owned()
            .map_err(|_| TerminalError::Limit.into())
    }

    fn register(&self, owner: Option<String>, mut session: Session) -> Result<Value> {
        session.info["sharedViewport"] = true.into();
        let info = session.info.clone();
        self.owners
            .lock()
            .map_err(|_| Error::Closed)?
            .entry(owner)
            .or_default()
            .sessions
            .push(Arc::new(session));
        Ok(info)
    }

    fn list(&self, owner: &Option<String>, cwd: Option<String>) -> Result<Value> {
        let project = cwd.as_deref().map(protocol::project_key);
        let owners = self.owners.lock().map_err(|_| Error::Closed)?;
        let sessions = owners
            .get(owner)
            .into_iter()
            .flat_map(|owner| &owner.sessions)
            .filter(|entry| project.as_ref().is_none_or(|value| value == &entry.project))
            .map(|entry| {
                let mut info = entry.info.clone();
                if entry.output.exited() {
                    info["exited"] = true.into();
                }
                info
            })
            .collect();
        Ok(Value::Array(sessions))
    }

    fn find(&self, owner: &Option<String>, id: &str) -> Result<Option<Arc<Session>>> {
        Ok(self
            .owners
            .lock()
            .map_err(|_| Error::Closed)?
            .get(owner)
            .and_then(|owner| owner.sessions.iter().find(|session| session.id == id))
            .cloned())
    }

    fn remove(&self, owner: &Option<String>, id: &str) -> Result<()> {
        let mut owners = self.owners.lock().map_err(|_| Error::Closed)?;
        if let Some(entries) = owners.get_mut(owner) {
            entries.sessions.retain(|session| session.id != id);
        }
        Ok(())
    }
}

async fn local_owner<R: tauri::Runtime>(
    app: &AppHandle<R>,
    identity: Option<GuiCloudIdentity>,
) -> Result<Option<String>> {
    let route = push_route(app).map_err(|_| Error::Closed)?;
    match (route, identity) {
        (None, None) => Ok(None),
        (Some(route), Some(identity))
            if route.base_url == identity.base_url.trim_end_matches('/')
                && route.owner_id == identity.user_id =>
        {
            Ok(Some(account_owner(app, &route).await?))
        }
        _ => Err(Error::Closed),
    }
}

async fn account_owner<R: tauri::Runtime>(
    app: &AppHandle<R>,
    route: &crate::cloud::PushRoute,
) -> Result<String> {
    let registry = app.state::<Registry>();
    let instance = app.clone();
    let account = route.clone();
    let device = registry
        .device
        .get_or_try_init(|| async move {
            tauri::async_runtime::spawn_blocking(move || {
                push_identity_for_route(&instance, &account)
            })
            .await
            .map_err(|_| Error::Closed)?
            .map(|info| info.device_id)
            .map_err(|_| Error::Closed)
        })
        .await?;
    let url = crate::cloud::device_websocket_url(&route.base_url, "device-chat")
        .map_err(|_| Error::Closed)?;
    Ok(json!([url, json!(route.owner_id).to_string(), device]).to_string())
}

async fn peer<R: tauri::Runtime>(
    app: &AppHandle<R>,
    owner: String,
    request: Request,
) -> Result<Value> {
    if matches!(request, Request::Open { .. } | Request::SshOpen { .. }) {
        // A transport session ID expires on disconnect and can never own a recoverable terminal.
        let route = push_route(app)
            .map_err(|_| Error::Closed)?
            .ok_or(Error::Closed)?;
        if owner != account_owner(app, &route).await? {
            return Err(Error::Closed);
        }
    }
    execute(app, Some(owner), request).await
}

/// The hosted HTTP adapter resolves its identity locally. Only the main window can forward a peer's namespace.
pub(crate) async fn local<R: tauri::Runtime>(
    app: AppHandle<R>,
    identity: Option<GuiCloudIdentity>,
    request: Request,
) -> std::result::Result<Value, String> {
    let owner = local_owner(&app, identity)
        .await
        .map_err(|e| e.to_string())?;
    execute(&app, owner, request)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn agent_hub_terminal(
    app: AppHandle,
    window: Window,
    identity: Option<GuiCloudIdentity>,
    request: Request,
) -> std::result::Result<Value, String> {
    super::authorize(&window).map_err(|e| e.to_string())?;
    local(app, identity, request).await
}

#[tauri::command]
pub(crate) async fn agent_hub_peer_terminal(
    app: AppHandle,
    window: Window,
    owner: String,
    request: Request,
) -> std::result::Result<Value, String> {
    super::authorize(&window).map_err(|e| e.to_string())?;
    peer(&app, owner, request).await.map_err(|e| e.to_string())
}

async fn execute<R: tauri::Runtime>(
    app: &AppHandle<R>,
    owner: Option<String>,
    request: Request,
) -> Result<Value> {
    let registry = app.state::<Registry>();
    match request {
        Request::List { cwd } => registry.list(&owner, cwd),
        Request::Open {
            cwd,
            size,
            project_cwd,
            npm_script,
        } => {
            opening::shell(
                app,
                owner,
                opening::Shell {
                    cwd,
                    size,
                    project_cwd,
                    npm_script,
                },
            )
            .await
        }
        Request::SshOpen { cwd, request } => opening::ssh(app, owner, cwd, *request).await,
        Request::Read {
            id,
            cursor,
            token,
            viewport,
        } => match registry.find(&owner, &id)? {
            Some(session) => {
                if let Some(viewport) = viewport {
                    if !session.output.exited() {
                        viewports::observe(app, &session, viewport).await?;
                    }
                }
                actions::read(app, &session, cursor, token).await
            }
            None if cursor.is_none() => Ok(json!([])),
            None => Ok(json!({"found":false,"cursor":0,"truncated":false,"events":[]})),
        },
        Request::Close { id } => {
            if let Some(session) = registry.find(&owner, &id)? {
                actions::close(app, &session).await?;
                registry.remove(&owner, &id)?;
            }
            Ok(Value::Null)
        }
        action => actions::perform(app, &owner, action).await,
    }
}

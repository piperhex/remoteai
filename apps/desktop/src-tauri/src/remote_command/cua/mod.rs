//! Remote Command carries only a one-use dispatch ticket. Tool inputs and screenshots
//! stay on the authenticated desktop chat connection which issued the ticket.
pub(crate) mod host;
mod protocol;
mod view;

use super::{agent_hub, bridge, state, RemoteError, Result};
use crate::cloud::{project_identity, GuiCloudIdentity};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};
use tauri::{AppHandle, Runtime};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

pub(crate) use host::Host;
use protocol::Call;

pub(crate) const TOOL: &str = "remote_cua";
pub(super) const ROUTE: &str = "/api/v1/remote-cua";

#[derive(Clone, Copy, Debug)]
pub(crate) enum Failure {
    Invalid,
    Unsupported,
    Disabled,
    Unavailable,
    Unknown,
    Inspect,
    TooLarge,
}

impl std::fmt::Display for Failure {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(super::messages::computer(*self))
    }
}

impl From<Failure> for RemoteError {
    fn from(value: Failure) -> Self {
        Self::Computer(value)
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    session: Uuid,
    call: Call,
}

pub(super) fn call(
    root: &Path,
    grant: (&str, &str),
    session: Uuid,
    arguments: &Value,
) -> Result<Value> {
    let call = Call::parse(arguments.clone())?;
    let request = Request { session, call };
    let mut reply = bridge::post(root, grant, ROUTE, &request).map_err(|error| match error {
        RemoteError::Connection => RemoteError::from(Failure::Unknown),
        other => other,
    })?;
    if let Some(message) = reply["error"].as_str() {
        return Ok(json!({"isError":true,"content":[{"type":"text","text":message}]}));
    }
    protocol::result(reply.get_mut("result").ok_or(Failure::Unknown)?.take()).map_err(Into::into)
}

/// Local credentials never travel to the renderer or peer. Either end can withdraw access.
struct Access {
    root: PathBuf,
    home: String,
    token: String,
}

impl Access {
    fn allowed(&self) -> bool {
        state::authorized(&self.root, &self.home, &self.token)
    }

    async fn revoked(self: &Arc<Self>) {
        loop {
            tokio::time::sleep(Duration::from_millis(500)).await;
            let access = self.clone();
            if !tauri::async_runtime::spawn_blocking(move || access.allowed())
                .await
                .unwrap_or(false)
            {
                return;
            }
        }
    }
}

#[derive(Clone)]
pub(crate) struct Dispatch {
    access: Arc<Access>,
    identity: GuiCloudIdentity,
    device: Uuid,
    cancel: CancellationToken,
}

impl Dispatch {
    pub(crate) fn new(
        root: &Path,
        (home, token): (String, String),
        identity: GuiCloudIdentity,
        device: Uuid,
    ) -> Self {
        Self {
            access: Arc::new(Access {
                root: root.to_owned(),
                home,
                token,
            }),
            identity,
            device,
            cancel: CancellationToken::new(),
        }
    }

    pub(crate) fn destination(&self) -> (GuiCloudIdentity, String) {
        (self.identity.clone(), self.device.to_string())
    }

    fn allowed(&self) -> bool {
        !self.cancel.is_cancelled() && self.access.allowed()
    }

    pub(crate) async fn revoked(&self) {
        self.access.revoked().await
    }

    pub(crate) async fn send(
        self,
        app: AppHandle,
        ticket: Uuid,
    ) -> std::result::Result<(), String> {
        tauri::async_runtime::spawn_blocking(move || {
            if !self.allowed() || ticket.is_nil() {
                return Err(RemoteError::Disabled);
            }
            let action = agent_hub::RunRequest::new(self.identity.clone(), self.device, ticket);
            action.dispatch(&app, || self.allowed())
        })
        .await
        .map_err(|_| "REMOTE_CONVERSATION_UNKNOWN")?
        .map_err(|error| {
            match error {
                RemoteError::Busy => "REMOTE_CUA_BUSY",
                RemoteError::Denied
                | RemoteError::Disabled
                | RemoteError::InvalidRequest
                | RemoteError::Authentication => "REMOTE_CONVERSATION_UNAVAILABLE",
                _ => "REMOTE_CONVERSATION_UNKNOWN",
            }
            .into()
        })
    }
}

pub(super) fn forward<R: Runtime>(
    app: &AppHandle<R>,
    root: &Path,
    (home, token): (String, String),
    bytes: &[u8],
) -> Result<Value> {
    let Request { session, call } = serde_json::from_slice(bytes).map_err(|_| Failure::Invalid)?;
    let device = call.validate()?;
    let (identity, current) = project_identity(app).map_err(|_| RemoteError::Authentication)?;
    if session.is_nil() || device.to_string() == current {
        return Err(Failure::Invalid.into());
    }
    let grant = Dispatch::new(root, (home, token), identity.clone(), device);
    // A slow control connection may still be waiting for the directory after the renderer exits.
    let _cancel = grant.cancel.clone().drop_guard();
    if !grant.allowed() {
        return Err(RemoteError::Disabled);
    }
    let params =
        json!({"name":TOOL,"session":session,"arguments":{"identity":identity,"call":call}});
    let result = tauri::async_runtime::block_on(
        crate::remote_chat::conversation_tools::request_cua(app, grant.clone(), params),
    );
    if !grant.allowed() || !same_host(app, &identity, &current) {
        return Err(Failure::Unknown.into());
    }
    let mut reply = result.map_err(|error| failure(&error))?;
    if reply["deviceId"] != device.to_string() {
        return Err(Failure::Unknown.into());
    }
    protocol::result(reply.get_mut("result").ok_or(Failure::Unknown)?.take()).map_err(Into::into)
}

fn same_host<R: Runtime>(app: &AppHandle<R>, expected: &GuiCloudIdentity, device: &str) -> bool {
    project_identity(app).is_ok_and(|(identity, current)| {
        identity.user_id == expected.user_id
            && identity.base_url == expected.base_url
            && current == device
    })
}

fn failure(code: &str) -> RemoteError {
    match code {
        "REMOTE_CUA_BUSY" => RemoteError::Busy,
        "REMOTE_CUA_INVALID" => Failure::Invalid.into(),
        "REMOTE_CUA_DISABLED" => Failure::Disabled.into(),
        "REMOTE_CUA_INSPECT" => Failure::Inspect.into(),
        "REMOTE_CUA_TOO_LARGE" => Failure::TooLarge.into(),
        "REMOTE_CONVERSATION_UNSUPPORTED" => Failure::Unsupported.into(),
        "REMOTE_CONVERSATION_UNAVAILABLE" | "REMOTE_CONVERSATION_TIMEOUT" => {
            Failure::Unavailable.into()
        }
        _ => Failure::Unknown.into(),
    }
}

#[cfg(test)]
mod tests;

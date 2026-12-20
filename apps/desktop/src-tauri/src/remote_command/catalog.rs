//! Read-only target discovery for AgentHub composers, using the executing host's cloud account.
use super::{client, protocol::ToolRequest, state, RemoteError, Result};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Computer {
    device_id: String,
    name: String,
    platform: String,
    online: bool,
    available: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    android_access: Option<AndroidAccess>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum AndroidAccess {
    Basic,
    Adb,
    Root,
}

#[derive(Deserialize)]
struct Catalog {
    computers: Vec<Computer>,
}

pub(crate) async fn list(app: tauri::AppHandle, home: PathBuf) -> Result<Vec<Computer>> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = super::root()?;
        let id = state::home_id(&home);
        let record = state::read(&root, &id)?
            .filter(|record| record.enabled)
            .ok_or(RemoteError::Disabled)?;
        let value = client::call(&app, ToolRequest::List, || {
            state::authorized(&root, &id, &record.token)
        })?;
        let catalog: Catalog =
            serde_json::from_value(value).map_err(|_| RemoteError::Connection)?;
        Ok(catalog.computers)
    })
    .await
    .map_err(|_| RemoteError::Connection)?
}

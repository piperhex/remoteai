//! Isolated multi-CLI worker. All process and filesystem work stays off the UI thread.
mod node;
mod process;
mod protocol;
#[cfg(windows)]
mod windows_job;

use crate::local_proxy::gui_speed;
use std::sync::Arc;
use tauri::{AppHandle, State};
use tokio::sync::Mutex;

pub(crate) use node::executable as node_executable;
pub(crate) use protocol::Request;
type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, thiserror::Error)]
pub(super) enum Error {
    #[error("client.cliGui.nodeRequired")]
    Startup,
    #[error("client.cliGui.connectionFailed")]
    Connection,
    #[error("client.cliGui.invalidRequest")]
    Invalid,
    #[error("{0}")]
    Worker(String),
}

#[derive(Default)]
pub(crate) struct CliGuiState(Mutex<Option<Arc<process::Client>>>);

#[tauri::command]
pub(crate) async fn cli_gui_request(
    app: AppHandle,
    state: State<'_, CliGuiState>,
    request: Request,
) -> std::result::Result<serde_json::Value, String> {
    execute(app, &state, request)
        .await
        .map_err(|error| error.to_string())
}

async fn execute(
    app: AppHandle,
    state: &CliGuiState,
    request: Request,
) -> Result<serde_json::Value> {
    let request = request.prepare(&app).await?;
    let client = {
        let mut current = state.0.lock().await;
        if !current.as_ref().is_some_and(|client| client.alive()) {
            *current = Some(process::Client::start(app.clone()).await?);
        }
        Arc::clone(current.as_ref().ok_or(Error::Connection)?)
    };
    if !request.creates_session() {
        return client.request(request).await;
    }
    let speed = gui_speed::initial(&app, None).await;
    let created = client.request(request).await?;
    // Only proxy-backed agents have a route. The worker sends it as the session-id header.
    if let Some(id) = created["metricsSessionId"].as_str() {
        gui_speed::created(&app, id, speed).await;
    }
    Ok(created)
}

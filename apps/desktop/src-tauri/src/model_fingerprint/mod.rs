//! The desktop that owns the credentials sends three isolated probes. Only progress,
//! numeric metrics and the local ranking cross the IPC boundary.
mod catalog;
mod jobs;
mod reply;
mod round;
#[cfg(test)]
mod tests;

pub(crate) use jobs::Registry;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime, Webview};
use uuid::Uuid;

const SAMPLES: usize = 3;
type Result<T> = std::result::Result<T, Failure>;

/// Stable codes only. A network error can contain upstream text, an endpoint or credentials.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, thiserror::Error)]
#[serde(rename_all = "camelCase")]
#[error("{self:?}")]
pub(crate) enum Failure {
    Unavailable,
    Unsupported,
    Busy,
    Expired,
    Connection,
    Credentials,
    Quota,
    InvalidReply,
    Reference,
    Insufficient,
    NotModel,
    Interrupted,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Kind {
    Official,
    Provider,
}

#[derive(Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Selection {
    kind: Kind,
    id: String,
    model: String,
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum Request {
    List,
    Start { run_id: Uuid, target: Selection },
    Status { run_id: Uuid },
    Cancel { run_id: Uuid },
}

#[derive(Serialize)]
#[serde(untagged)]
pub(crate) enum Reply {
    List(Vec<catalog::Source>),
    Progress(jobs::Progress),
}

#[tauri::command]
pub(crate) async fn model_fingerprint_request<R: Runtime>(
    webview: Webview<R>,
    request: Request,
) -> Result<Reply> {
    // Only the dashboard hosts the local UI and the authenticated remote command handler.
    if webview.label() != "main" || webview.window().label() != "main" {
        return Err(Failure::Unavailable);
    }
    execute(webview.app_handle().clone(), request).await
}

/// Shared by the dashboard and the authenticated headless request worker.
pub(crate) async fn execute<R: Runtime>(app: AppHandle<R>, request: Request) -> Result<Reply> {
    let state = app
        .try_state::<Registry>()
        .ok_or(Failure::Unavailable)?
        .inner()
        .clone();
    tauri::async_runtime::spawn_blocking(move || dispatch(app, &state, request))
        .await
        .map_err(|_| Failure::Interrupted)?
}

fn dispatch<R: Runtime>(app: AppHandle<R>, state: &Registry, request: Request) -> Result<Reply> {
    let status = match request {
        Request::List => return catalog::sources(&app).map(Reply::List),
        Request::Start { run_id, target } => {
            let (progress, start) = state.begin(run_id, &target)?;
            if start {
                launch(app, state.clone(), run_id, target);
            }
            progress
        }
        Request::Status { run_id } => state.status(run_id)?,
        Request::Cancel { run_id } => state.cancel(run_id)?,
    };
    Ok(Reply::Progress(status))
}

fn launch<R: Runtime>(app: AppHandle<R>, state: Registry, id: Uuid, selection: Selection) {
    // Model calls can outlast a remote RPC deadline. Never replay a paid request on a status poll.
    tauri::async_runtime::spawn(async move {
        let worker = state.clone();
        let result = tauri::async_runtime::spawn_blocking(move || {
            let probe = catalog::prepare(&app, selection)?;
            round::run(&worker, id, |prompt| probe.send(&app, prompt))
        })
        .await
        .unwrap_or(Err(Failure::Interrupted));
        state.finish(id, result);
    });
}

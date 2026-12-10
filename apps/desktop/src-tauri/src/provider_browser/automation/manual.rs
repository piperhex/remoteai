use super::{Action, Error, Request, Result};
use serde_json::{json, Value};
use tauri::Webview;

#[tauri::command]
pub(crate) async fn provider_browser_interact(
    webview: Webview,
    request: Request,
) -> std::result::Result<Value, String> {
    perform(webview, request)
        .await
        .map_err(|error| error.to_string())
}

async fn perform(owner: Webview, request: Request) -> Result<Value> {
    request.validate()?;
    let id = request.tab_id.as_deref().ok_or(Error::Invalid)?;
    let id = uuid::Uuid::parse_str(id).map_err(|_| Error::Invalid)?;
    let view = tauri::async_runtime::spawn_blocking(move || {
        super::super::TabKind::Provider
            .child(&owner, id)
            .map_err(|_| Error::Missing)
    })
    .await
    .map_err(|_| Error::Unavailable)??;
    match request.action {
        #[cfg(windows)]
        Action::Screenshot => super::super::background_capture::capture(view).await,
        #[cfg(not(windows))]
        Action::Screenshot => super::screenshot::capture(view).await,
        Action::Navigate { url: address } => {
            use tauri::Manager;
            let url = super::url(view.app_handle(), &address)?;
            view.navigate(url).map_err(|_| Error::Unavailable)?;
            Ok(json!({"dispatched":true}))
        }
        Action::Reload => {
            view.reload().map_err(|_| Error::Unavailable)?;
            Ok(json!({"dispatched":true}))
        }
        Action::Stop => {
            tauri::async_runtime::spawn_blocking(move || super::super::platform::stop(&view))
                .await
                .map_err(|_| Error::Unavailable)?
                .map_err(|_| Error::Unavailable)?;
            Ok(json!({"stopped":true}))
        }
        Action::Click { .. }
        | Action::Type { .. }
        | Action::Select { .. }
        | Action::Scroll { .. }
        | Action::SelectedText
        | Action::Snapshot
        | Action::Back
        | Action::Forward
        | Action::Key { .. } => super::page::execute(&view, &request.action).await,
        _ => Err(Error::Invalid),
    }
}

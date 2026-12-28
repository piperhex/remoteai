use remoteai_android_display::{Manager, Reader, Reply, Request};
use tauri::{ipc::Response, Manager as _, Runtime, State, Webview};

pub(crate) mod workspaces;

#[cfg(test)]
mod tests;

fn authorize<R: Runtime>(webview: &Webview<R>) -> Result<(), String> {
    if webview.label() != "main" || webview.window().label() != "main" {
        return Err("client.androidDisplay.unavailable".into());
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn android_display<R: Runtime>(
    webview: Webview<R>,
    manager: State<'_, Manager>,
    request: Request,
    remote_owner: Option<String>,
) -> Result<Reply, String> {
    authorize(&webview)?;
    // The viewing computer gates its own windows. The host verifies the link and
    // live binding instead of looking up a remote window in its local registry.
    if remote_owner.is_some() || !matches!(request, Request::Input { .. }) {
        return dispatch(manager.inner().clone(), request, remote_owner).await;
    }
    let app = webview.app_handle().clone();
    let manager = manager.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let registry = app
            .try_state::<workspaces::Registry>()
            .ok_or(remoteai_android_display::Error::Unavailable)?;
        registry.input(&manager, request)
    })
    .await
    .map_err(|_| "client.androidDisplay.unavailable".to_owned())?
    .map_err(|error| error.to_string())
}

/// The hosted web worker has already authenticated the request before reaching this adapter.
pub(crate) async fn dispatch(
    manager: Manager,
    request: Request,
    remote_owner: Option<String>,
) -> Result<Reply, String> {
    tauri::async_runtime::spawn_blocking(move || {
        manager.request_from(request, remote_owner.as_deref())
    })
    .await
    .map_err(|_| "client.androidDisplay.unavailable".to_owned())?
    .map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) async fn android_display_read<R: Runtime>(
    webview: Webview<R>,
    manager: State<'_, Manager>,
    reader: Reader,
) -> Result<Response, String> {
    let main = authorize(&webview).is_ok();
    let label = webview.label().to_owned();
    if !main && webview.window().label() != label {
        return Err("client.androidDisplay.unavailable".into());
    }
    let app = webview.app_handle().clone();
    let manager = manager.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        if !main
            && !app
                .try_state::<workspaces::Registry>()
                .is_some_and(|r| r.can_read(&label, reader))
        {
            return Err(remoteai_android_display::Error::Unavailable);
        }
        manager.read(reader)
    })
    .await
    .map_err(|_| "client.androidDisplay.disconnected".to_owned())?
    .map(Response::new)
    .map_err(|error| error.to_string())
}

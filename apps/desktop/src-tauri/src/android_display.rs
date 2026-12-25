use remoteai_android_display::{Manager, Reader, Reply, Request};
use tauri::{ipc::Response, Runtime, State, Webview};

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
) -> Result<Reply, String> {
    authorize(&webview)?;
    dispatch(manager.inner().clone(), request).await
}

/// The hosted web worker has already authenticated the request before reaching this adapter.
pub(crate) async fn dispatch(manager: Manager, request: Request) -> Result<Reply, String> {
    tauri::async_runtime::spawn_blocking(move || manager.request(request))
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
    authorize(&webview)?;
    let manager = manager.inner().clone();
    tauri::async_runtime::spawn_blocking(move || manager.read(reader))
        .await
        .map_err(|_| "client.androidDisplay.disconnected".to_owned())?
        .map(Response::new)
        .map_err(|error| error.to_string())
}

//! Interactive WebView2 coverage for binary IPC and real Explorer handoff.
use base64::{engine::general_purpose::STANDARD, Engine};
use tauri::Manager;

use super::{storage::OpenError, DownloadFileState};

#[tauri::command]
async fn fixture_legacy_write(
    app: tauri::AppHandle,
    id: String,
    data: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = STANDARD.decode(data).map_err(|_| OpenError::Invalid)?;
        app.state::<DownloadFileState>()
            .0
            .lock()
            .map_err(|_| OpenError::Storage)?
            .write(&id, &bytes)
    })
    .await
    .unwrap()
    .map_err(|error| error.to_string())
}

#[tauri::command]
fn fixture_cached_path(app: tauri::AppHandle, id: String) -> Option<String> {
    app.state::<DownloadFileState>()
        .0
        .lock()
        .unwrap()
        .opened(&id)
        .map(|download| download.path.to_string_lossy().into_owned())
}

#[test]
#[ignore = "interactive download performance fixture; requires Vite on 1554"]
fn download_open_fixture() {
    let mut context = tauri::generate_context!();
    context.config_mut().identifier = "dev.codex.switch.download-open-test".into();
    for window in &mut context.config_mut().app.windows {
        window.create = false;
    }
    let mut arguments = context.config().app.windows[0]
        .additional_browser_args
        .clone()
        .unwrap_or_default();
    arguments.push_str(" --remote-debugging-port=9374");
    context.config_mut().build.dev_url = Some("http://127.0.0.1:1554".parse().unwrap());
    tauri::Builder::default()
        .any_thread()
        .manage(DownloadFileState::default())
        .invoke_handler(tauri::generate_handler![
            super::download_file_action,
            super::write::download_file_write,
            fixture_legacy_write,
            fixture_cached_path,
        ])
        .setup(move |app| {
            let url = "http://127.0.0.1:1554/scripts/download-open-harness/index.html";
            crate::webview_windows::builder(
                app.handle(),
                "main",
                tauri::WebviewUrl::External(url.parse()?),
            )
            .additional_browser_args(&arguments)
            .title("Download open verification")
            .inner_size(1500.0, 900.0)
            .focused(false)
            .build()?;
            Ok(())
        })
        .run(context)
        .unwrap();
}

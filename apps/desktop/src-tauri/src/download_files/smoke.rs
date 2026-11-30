//! Interactive coverage for real native disk downloads and Explorer handoff.
use super::DownloadFileState;
use tauri::Manager;

#[tauri::command]
async fn fixture_download_path(app: tauri::AppHandle, id: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let entry = app
            .state::<DownloadFileState>()
            .get(&super::root(&app)?, &id)?;
        let download = entry
            .lock()
            .map_err(|_| super::model::DownloadError::Storage)?;
        let record = download
            .record
            .as_ref()
            .ok_or(super::model::DownloadError::Missing)?;
        super::disk::ready_path(&download.directory, record)
            .map(|path| path.to_string_lossy().into_owned())
    })
    .await
    .unwrap()
    .map_err(|error| error.to_string())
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
            fixture_download_path,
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

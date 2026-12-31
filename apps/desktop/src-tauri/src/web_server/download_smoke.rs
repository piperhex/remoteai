//! Isolated native/HTTP download integration host; no installed-client data or settings.
use super::*;
use std::time::{Duration, Instant};

pub(crate) struct DownloadSmokeRoot(pub std::path::PathBuf);

#[test]
#[ignore = "native and LAN download fixture; requires Vite on 1567"]
fn serves_shared_downloads() {
    let directory = tempfile::tempdir().unwrap();
    let mut context = tauri::generate_context!();
    context.config_mut().identifier = "dev.codex.switch.download-sync-smoke".into();
    for window in &mut context.config_mut().app.windows {
        window.create = false;
    }
    context.config_mut().build.dev_url = Some("http://127.0.0.1:1567".parse().unwrap());
    let mut arguments = context.config().app.windows[0]
        .additional_browser_args
        .clone()
        .unwrap_or_default();
    arguments.push_str(" --remote-debugging-port=9377");
    tauri::Builder::default()
        .any_thread()
        .manage(DownloadSmokeRoot(directory.path().into()))
        .manage(crate::download_files::DownloadFileState::default())
        .manage(crate::codex_gui::web::WebEventState::default())
        .manage(crate::codex_gui::GuiState::default())
        .invoke_handler(tauri::generate_handler![
            crate::chatgpt_package::installed_chatgpt_package,
            crate::download_files::download_file_action,
            crate::download_files::push::set_download_watch,
            crate::download_files::write::download_file_write,
            crate::provider_browser::downloads::browser_downloads,
        ])
        .setup(move |app| {
            start_server(
                app.handle().clone(),
                WebServerConfiguration {
                    port: 18337,
                    listen_on_all_interfaces: true,
                    lan_api_key: Some("download-sync-smoke-key".into()),
                },
            )
            .map_err(std::io::Error::other)?;
            crate::webview_windows::builder(
                app.handle(),
                "main",
                tauri::WebviewUrl::External(
                    "http://127.0.0.1:1567/e2e/download-sync-harness.html".parse()?,
                ),
            )
            .additional_browser_args(&arguments)
            .title("Download synchronization verification")
            .inner_size(1440.0, 900.0)
            .focused(false)
            .build()?;
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                let deadline = Instant::now() + Duration::from_secs(300);
                while Instant::now() < deadline {
                    std::thread::sleep(Duration::from_secs(1));
                }
                stop_server();
                handle.exit(0);
            });
            Ok(())
        })
        .run(context)
        .unwrap();
}

//! The desktop shell owns default-app selection. These commands are never served over hosted IPC.
#[cfg(target_os = "linux")]
#[path = "linux.rs"]
mod platform;
#[cfg(target_os = "macos")]
#[path = "macos.rs"]
mod platform;
#[cfg(windows)]
#[path = "windows.rs"]
mod platform;

use tauri::Webview;

const UNAVAILABLE: &str = "defaultBrowserUnavailable";

/// Check both link types every time the user opens the menu, including after returning from Settings.
#[tauri::command]
pub(crate) async fn is_default_browser(webview: Webview) -> Result<bool, &'static str> {
    if webview.label() != "main" {
        return Err(UNAVAILABLE);
    }
    tauri::async_runtime::spawn_blocking(platform::is_default)
        .await
        .map_err(|_| UNAVAILABLE)
}

#[tauri::command]
pub(crate) async fn request_default_browser(webview: Webview) -> Result<(), &'static str> {
    if webview.label() != "main" {
        return Err(UNAVAILABLE);
    }
    tauri::async_runtime::spawn_blocking(platform::request)
        .await
        .map_err(|_| UNAVAILABLE)?
        .then_some(())
        .ok_or(UNAVAILABLE)
}

//! The desktop downloads public files directly. Browser-only responses stay in their original session.
mod files;
#[cfg(any(test, windows))]
mod links;
#[cfg(windows)]
pub(crate) use files::completed_icon;
pub(crate) use files::preview_path;
#[cfg(windows)]
pub(crate) use files::restore_destination;
#[cfg(all(test, windows))]
mod smoke;
#[cfg(windows)]
pub(super) mod windows;
#[cfg(windows)]
pub(crate) use windows::pdf::pdf_path;

use serde::{Deserialize, Serialize};
use tauri::{Manager, Webview};

#[derive(Debug, thiserror::Error)]
pub(super) enum Error {
    #[error("client.downloads.browser.unavailable")]
    Unavailable,
    #[error("market.invalid")]
    Invalid,
}
type Result<T> = std::result::Result<T, Error>;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Snapshot {
    id: String,
    name: String,
    origin: String,
    #[serde(default)]
    can_copy_link: bool,
    // Signed URLs must never travel with progress events or the shared task index.
    #[cfg(windows)]
    #[serde(skip)]
    download_url: Option<String>,
    status: Status,
    received: u64,
    size: u64,
    created_at: u64,
    awaiting_confirmation: bool,
    can_resume: bool,
    #[serde(default)]
    retryable: bool,
    sequence: u64,
}

#[derive(Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Status {
    Paused,
    Downloading,
    Completed,
    Failed,
}

impl Snapshot {
    #[cfg(windows)]
    fn new(id: String, path: &std::path::Path, uri: &str, pending: bool) -> Self {
        use std::time::{SystemTime, UNIX_EPOCH};
        let download_url = links::download_url(uri);
        Self {
            id,
            name: path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
            origin: url::Url::parse(uri.strip_prefix("blob:").unwrap_or(uri))
                .map(|url| url.origin().ascii_serialization())
                .unwrap_or_default(),
            can_copy_link: download_url.is_some(),
            download_url,
            status: if pending {
                Status::Paused
            } else {
                Status::Downloading
            },
            received: 0,
            size: 0,
            created_at: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64,
            awaiting_confirmation: pending,
            can_resume: true,
            retryable: false,
            sequence: 0,
        }
    }
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Action {
    #[serde(rename = "action")]
    Toggle,
    Pause,
    Resume,
    Retry,
    AutoRetry,
    Remove,
    Open,
    Reveal,
    CopyLink,
    #[cfg(windows)]
    SavePdf,
}

#[cfg(any(test, windows))]
fn insecure(url: &str) -> bool {
    let value = url.strip_prefix("blob:").unwrap_or(url);
    url::Url::parse(value).is_ok_and(|url| url.scheme() == "http")
}

#[tauri::command]
pub(crate) async fn browser_downloads(
    webview: Webview,
) -> std::result::Result<Vec<Snapshot>, String> {
    if webview.label() != "main" {
        return Err(Error::Invalid.to_string());
    }
    hosted_list(webview.app_handle()).await
}

pub(crate) async fn hosted_list(
    app: &tauri::AppHandle,
) -> std::result::Result<Vec<Snapshot>, String> {
    #[cfg(windows)]
    return windows::list(app).await.map_err(|error| error.to_string());
    #[cfg(not(windows))]
    {
        // Native browser download tracking is currently implemented by the Windows engine.
        let _ = app;
        Ok(Vec::new())
    }
}

#[tauri::command]
pub(crate) async fn browser_download_action(
    webview: Webview,
    id: String,
    action: Action,
) -> std::result::Result<Option<Snapshot>, String> {
    if webview.label() != "main" || uuid::Uuid::parse_str(&id).is_err() {
        return Err(Error::Invalid.to_string());
    }
    let app = webview.app_handle().clone();
    #[cfg(windows)]
    if matches!(action, Action::CopyLink) {
        use tauri_plugin_clipboard_manager::ClipboardExt;
        let link = links::resolve(&app, id)
            .await
            .map_err(|error| error.to_string())?;
        return tauri::async_runtime::spawn_blocking(move || app.clipboard().write_text(link))
            .await
            .map_err(|_| Error::Unavailable.to_string())?
            .map(|()| None)
            .map_err(|_| Error::Unavailable.to_string());
    }
    #[cfg(windows)]
    if matches!(action, Action::SavePdf) {
        return windows::pdf::save(&app, id)
            .await
            .map(Some)
            .map_err(|error| error.to_string());
    }
    hosted_action(app, id, action).await.map(|_| None)
}

pub(crate) async fn hosted_action(
    app: tauri::AppHandle,
    id: String,
    action: Action,
) -> std::result::Result<Option<String>, String> {
    if uuid::Uuid::parse_str(&id).is_err() {
        return Err(Error::Invalid.to_string());
    }
    #[cfg(windows)]
    if matches!(action, Action::SavePdf) {
        return Err(Error::Invalid.to_string());
    }
    #[cfg(windows)]
    if matches!(action, Action::CopyLink) {
        // The hosted client must write its own clipboard, never the host computer's.
        return links::resolve(&app, id)
            .await
            .map(Some)
            .map_err(|error| error.to_string());
    }
    if matches!(action, Action::Open | Action::Reveal) {
        #[cfg(windows)]
        let path = windows::completed_path(&app, id.clone())
            .await
            .map_err(|error| error.to_string())?;
        #[cfg(not(windows))]
        let path = None;
        return tauri::async_runtime::spawn_blocking(move || files::open(&app, &id, action, path))
            .await
            .map_err(|_| Error::Unavailable.to_string())?
            .map(|()| None)
            .map_err(|error| error.to_string());
    }
    #[cfg(windows)]
    {
        windows::control(&app, id.clone(), action)
            .await
            .map_err(|error| error.to_string())?;
        if matches!(action, Action::Remove) {
            links::forget(app, id)
                .await
                .map_err(|error| error.to_string())?;
        }
        Ok(None)
    }
    #[cfg(not(windows))]
    Err(Error::Unavailable.to_string())
}

#[cfg(test)]
mod tests {
    use super::insecure;
    #[test]
    fn http_and_http_blobs_require_individual_confirmation() {
        for url in [
            "http://172.16.200.97:8019/file.apk",
            "blob:http://172.16.200.97:8019/id",
        ] {
            assert!(insecure(url));
        }
        for url in [
            "https://example.com/file.apk",
            "blob:https://example.com/id",
            "data:text/plain,hello",
        ] {
            assert!(!insecure(url));
        }
    }
}

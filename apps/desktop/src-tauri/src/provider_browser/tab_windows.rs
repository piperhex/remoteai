//! Detached tab chrome is a same-origin blank popup. All application IPC stays in its opener.
use tauri::{
    webview::NewWindowResponse, AppHandle, Manager, Webview, WebviewUrl, WebviewWindowBuilder,
};
use uuid::Uuid;

const PREFIX: &str = "browser-tabs-";

pub(crate) fn with_tab_windows<'a>(
    app: &AppHandle,
    builder: WebviewWindowBuilder<'a, tauri::Wry, AppHandle>,
) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    let app = app.clone();
    builder.on_new_window(move |url, features| {
        let Some(id) = url
            .as_str()
            .strip_prefix("about:blank#browser-tabs-")
            .and_then(|id| Uuid::parse_str(id).ok())
        else {
            // The WebView2 overlay handler supplies its own controller for its separate ticket.
            return NewWindowResponse::Deny;
        };
        let label = format!("{PREFIX}{id}");
        let popup =
            crate::webview_windows::builder(&app, &label, WebviewUrl::External(url.clone()))
                .window_features(features)
                // Keep the opener's pressed pointer captured until the tab is dropped.
                .focused(false)
                .decorations(false)
                .shadow(false)
                .disable_tauri_bridge()
                .on_navigation(move |next| next.as_str() == "about:blank" || next == &url)
                .on_new_window(|_, _| NewWindowResponse::Deny)
                .title("Remote AI")
                .min_inner_size(440., 300.)
                .on_document_title_changed(|window, title| {
                    if let Err(error) = window.set_title(&title) {
                        eprintln!("Browser window title unavailable: {error}");
                    }
                })
                .build();
        match popup {
            Ok(window) => NewWindowResponse::Create { window },
            Err(error) => {
                eprintln!("Browser window creation failed: {error}");
                NewWindowResponse::Deny
            }
        }
    })
}

pub(super) fn destination(owner: &Webview, id: Option<Uuid>) -> super::Result<tauri::Window> {
    match id {
        None => Ok(owner.window()),
        Some(id) => owner
            .app_handle()
            .get_window(&format!("{PREFIX}{id}"))
            .ok_or(super::BrowserError::Unavailable),
    }
}

#[derive(serde::Deserialize)]
pub(crate) struct ScreenPosition {
    x: i32,
    y: i32,
}

/// A detached window with one tab can follow the drop without replacing its content or shell.
#[tauri::command]
pub(crate) async fn browser_position_tab_window(
    webview: Webview,
    window_id: Uuid,
    position: ScreenPosition,
) -> Result<(), String> {
    if webview.label() != "main" {
        return Err(super::BrowserError::Invalid.to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        destination(&webview, Some(window_id))?
            .set_position(tauri::LogicalPosition::new(position.x, position.y))
            .map_err(|_| super::BrowserError::Unavailable)
    })
    .await
    .map_err(|_| super::BrowserError::Unavailable.to_string())?
    .map_err(|e| e.to_string())
}

/// Move the live page before releasing its old window, including when it contains the last tab.
#[tauri::command]
pub(crate) async fn browser_move_tab(
    webview: Webview,
    id: Uuid,
    window_id: Option<Uuid>,
) -> Result<(), String> {
    if webview.label() != "main" {
        return Err(super::BrowserError::Invalid.to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let target = destination(&webview, window_id)?;
        for prefix in [super::LABEL_PREFIX, "conversation-browser-"] {
            if let Some(view) = webview.app_handle().get_webview(&format!("{prefix}{id}")) {
                if view.window().label() != target.label() {
                    view.reparent(&target)
                        .map_err(|_| super::BrowserError::Unavailable)?;
                }
            }
        }
        Ok::<_, super::BrowserError>(())
    })
    .await
    .map_err(|_| super::BrowserError::Unavailable.to_string())?
    .map_err(|e| e.to_string())
}

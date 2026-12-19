//! Detached tab chrome is a same-origin blank popup. All application IPC stays in its opener.
use tauri::{webview::NewWindowResponse, AppHandle, Manager, Webview, WebviewWindowBuilder};
use uuid::Uuid;

pub(super) const PREFIX: &str = "browser-tabs-";

pub(super) fn label(id: Option<Uuid>) -> String {
    id.map_or_else(|| "main".into(), |id| format!("{PREFIX}{id}"))
}

fn window_ticket(url: &str) -> Option<(&'static str, Uuid)> {
    let name = url.strip_prefix("about:blank#");
    // WebKit on macOS 13 encodes the fragment separator in the native opening request.
    #[cfg(target_os = "macos")]
    let name = name.or_else(|| {
        url.strip_prefix("about:blank%23")
            .filter(|s| s.starts_with(PREFIX))
    });
    let name = name?;
    [PREFIX, "remote-display-"]
        .into_iter()
        .find_map(|prefix| Some((prefix, Uuid::parse_str(name.strip_prefix(prefix)?).ok()?)))
}

pub(crate) fn with_tab_windows<'a>(
    app: &AppHandle,
    builder: WebviewWindowBuilder<'a, tauri::Wry, AppHandle>,
) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    let app = app.clone();
    builder.on_new_window(move |url, features| {
        let Some((prefix, id)) = window_ticket(url.as_str()) else {
            return NewWindowResponse::Deny;
        };
        let display = prefix == "remote-display-";
        let label = format!("{prefix}{id}");
        #[cfg(not(target_os = "macos"))]
        let initial = tauri::WebviewUrl::External(url.clone());
        #[cfg(target_os = "macos")]
        let Some(initial) = super::overlays::initial_window_url(&features, &url, display) else {
            return NewWindowResponse::Deny;
        };
        let popup = crate::webview_windows::builder(&app, &label, initial)
            .window_features(features)
            // Keep the opener's pressed pointer captured until the tab is dropped.
            .focused(display)
            .decorations(display)
            .shadow(display)
            .resizable(true)
            .maximizable(true)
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
            Ok(window) => {
                #[cfg(windows)]
                if !display {
                    super::inspector::windows::install_tab_window(&window);
                }
                NewWindowResponse::Create { window }
            }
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
            .get_window(&label(Some(id)))
            .ok_or(super::BrowserError::Unavailable),
    }
}

#[cfg(windows)]
fn set_drag_visibility(window: &tauri::Window, visible: bool) -> super::Result<()> {
    use windows_sys::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_CLOAK};

    // Hiding the HWND releases mouse capture. Cloaking only removes it from the compositor.
    let hwnd = window
        .hwnd()
        .map_err(|_| super::BrowserError::Unavailable)?;
    let cloak = i32::from(!visible);
    // SAFETY: The window owns this HWND and DWM reads one BOOL before returning.
    let result = unsafe {
        DwmSetWindowAttribute(
            hwnd.0,
            DWMWA_CLOAK as u32,
            (&raw const cloak).cast(),
            std::mem::size_of_val(&cloak) as u32,
        )
    };
    if result < 0 {
        return Err(super::BrowserError::Unavailable);
    }
    Ok(())
}

#[cfg(not(windows))]
fn set_drag_visibility(window: &tauri::Window, visible: bool) -> super::Result<()> {
    if visible {
        window.show()
    } else {
        window.hide()
    }
    .map_err(|_| super::BrowserError::Unavailable)
}

#[tauri::command]
pub(crate) async fn browser_tab_drag_visibility(
    webview: Webview,
    window_id: Uuid,
    visible: bool,
) -> Result<(), String> {
    if webview.label() != "main" {
        return Err(super::BrowserError::Invalid.to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        set_drag_visibility(&destination(&webview, Some(window_id))?, visible)
    })
    .await
    .map_err(|_| super::BrowserError::Unavailable.to_string())?
    .map_err(|e| e.to_string())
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

pub(super) fn move_to(view: &Webview, target: &tauri::Window) -> super::Result<()> {
    if view.window().label() == target.label() {
        return Ok(());
    }
    #[cfg(windows)]
    return super::inspector::windows::move_tab(view, target);
    #[cfg(not(windows))]
    {
        view.reparent(target)
            .map_err(|_| super::BrowserError::Unavailable)?;
        #[cfg(target_os = "macos")]
        super::overlays::page_attached(view)?;
        Ok(())
    }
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
                move_to(&view, &target)?;
            }
        }
        Ok::<_, super::BrowserError>(())
    })
    .await
    .map_err(|_| super::BrowserError::Unavailable.to_string())?
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_registered_blank_window_tickets_can_open() {
        let id = Uuid::new_v4();
        for prefix in [PREFIX, "remote-display-"] {
            assert_eq!(
                window_ticket(&format!("about:blank#{prefix}{id}")),
                Some((prefix, id))
            );
        }
        assert_eq!(
            window_ticket(&format!("about:blank%23{PREFIX}{id}")),
            cfg!(target_os = "macos").then_some((PREFIX, id))
        );
        for bad in [
            format!("https://example.test/#{PREFIX}{id}"),
            format!("about:blank%23{PREFIX}{id}?extra"),
            format!("about:blank#remoteai-browser-overlay-{id}"),
            format!("about:blank%2523{PREFIX}{id}"),
            format!("about:blank#{PREFIX}invalid"),
        ] {
            assert!(window_ticket(&bad).is_none());
        }
    }
}

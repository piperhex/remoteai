use super::{BrowserError, Result};
use std::collections::BTreeMap;

#[cfg(windows)]
pub(super) mod popups;
#[cfg(windows)]
mod windows;

/// Place a visible browser surface using the host document's CSS viewport.
/// Parked views and saved native frames already use the window's coordinate space.
pub(super) fn set_content_bounds(
    view: &tauri::Webview,
    bounds: super::Bounds,
) -> tauri::Result<()> {
    #[cfg(target_os = "macos")]
    {
        unsafe extern "C" {
            fn set_browser_content_bounds(page: *mut std::ffi::c_void, bounds: super::Bounds);
        }
        view.with_webview(move |native| {
            // SAFETY: The WKWebView is live on the main thread. Bounds matches the C BrowserRegion.
            unsafe { set_browser_content_bounds(native.inner(), bounds) }
        })
    }
    #[cfg(not(target_os = "macos"))]
    view.set_bounds(tauri::Rect {
        position: tauri::LogicalPosition::new(bounds.x, bounds.y).into(),
        size: tauri::LogicalSize::new(bounds.width, bounds.height).into(),
    })
}

pub(super) fn stop(view: &tauri::Webview) -> Result<()> {
    #[cfg(windows)]
    return windows::stop(view);
    #[cfg(not(windows))]
    view.eval("window.stop()")
        .map_err(|_| BrowserError::Unavailable)
}

pub(super) fn configure(
    view: &tauri::Webview,
    headers: (&str, &BTreeMap<String, String>),
    _mapping: Option<&super::mappings::BrowserMapping>,
    _incognito: bool,
) -> Result<()> {
    super::user_agents::tabs::bind(view, headers, _incognito)?;
    #[cfg(windows)]
    windows::configure_headers(view, headers, _mapping.cloned(), _incognito)?;
    super::user_agents::configure_new(view)?;
    #[cfg(target_os = "macos")]
    super::overlays::page_attached(view)?;
    #[cfg(target_os = "macos")]
    if let Some(mapping) = _mapping {
        mapping.configure_view(view)?;
    }
    #[cfg(not(windows))]
    configure_headers(view, headers.0, headers.1)?;
    Ok(())
}

#[cfg(not(windows))]
fn configure_headers(
    _: &tauri::Webview,
    _: &str,
    headers: &BTreeMap<String, String>,
) -> Result<()> {
    if headers.is_empty() {
        Ok(())
    } else {
        Err(BrowserError::HeadersUnsupported)
    }
}

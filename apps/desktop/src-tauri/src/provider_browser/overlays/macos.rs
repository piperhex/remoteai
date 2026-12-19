//! Keep all AppKit objects on the owning window's main thread.
use super::{Placement, Region};
use std::ffi::{c_char, c_void, CString};
use tauri::Webview;
use tokio::sync::oneshot;

const UNAVAILABLE: &str = "market.browserFailed";

unsafe extern "C" {
    fn isolate_browser_popup(config: *const c_void);
    fn prepare_browser_overlay(owner: *mut c_void, ticket: *const c_char) -> bool;
    fn place_browser_overlay(owner: *mut c_void, regions: *const Region, count: usize) -> bool;
    fn focus_browser_overlay(owner: *mut c_void) -> bool;
    fn raise_browser_overlay_above(page: *mut c_void);
}

/// Let WebKit navigate the detached tab once, retaining its same-origin opener. Loading its
/// encoded ticket as an independent URL in Wry would create an unrelated page.
pub(in crate::provider_browser) fn initial_window_url(
    features: &tauri::webview::NewWindowFeatures,
    url: &url::Url,
    display: bool,
) -> Option<tauri::WebviewUrl> {
    if display {
        return Some(tauri::WebviewUrl::External(url.clone()));
    }
    let config = &features.opener().target_configuration;
    // SAFETY: WebKit supplies this retained configuration in the main-thread new-window delegate.
    unsafe { isolate_browser_popup(objc2::rc::Retained::as_ptr(config).cast()) };
    Some(tauri::WebviewUrl::External(
        url::Url::parse("about:blank").ok()?,
    ))
}

async fn dispatch(
    owner: Webview,
    operation: impl FnOnce(*mut c_void) -> bool + Send + 'static,
) -> Result<(), String> {
    let (send, receive) = oneshot::channel();
    owner
        .with_webview(move |view| {
            // The renderer may have been closed while the main-thread callback was pending.
            let _ = send.send(operation(view.inner()));
        })
        .map_err(|_| UNAVAILABLE)?;
    match receive.await {
        Ok(true) => Ok(()),
        _ => Err(UNAVAILABLE.into()),
    }
}

/// A page can finish attaching while a menu with unchanged bounds is already open.
pub(in crate::provider_browser) fn page_attached(page: &Webview) -> super::super::Result<()> {
    page.with_webview(|view| {
        // SAFETY: The new sibling and its parent are only accessed on WebKit's main thread.
        unsafe { raise_browser_overlay_above(view.inner()) }
    })
    .map_err(|_| super::super::BrowserError::Unavailable)
}

pub(super) async fn prepare(owner: Webview) -> Result<String, String> {
    let ticket = format!(
        "about:blank#remoteai-browser-overlay-{}",
        uuid::Uuid::new_v4()
    );
    let value = CString::new(ticket.as_str()).map_err(|_| UNAVAILABLE)?;
    dispatch(owner, move |view| {
        // SAFETY: The owner is live on WebKit's main thread and the delegate copies the ticket.
        unsafe { prepare_browser_overlay(view, value.as_ptr()) }
    })
    .await?;
    Ok(ticket)
}

pub(super) async fn place(owner: Webview, placement: Placement) -> Result<(), String> {
    dispatch(owner, move |view| {
        let regions = placement.regions;
        // SAFETY: The live WKWebView and validated repr(C) slice are borrowed only during this call.
        unsafe { place_browser_overlay(view, regions.as_ptr(), regions.len()) }
    })
    .await
}

pub(super) async fn focus(owner: Webview) -> Result<(), String> {
    dispatch(owner, |view| {
        // SAFETY: WebKit supplies the owning WKWebView for the duration of this main-thread callback.
        unsafe { focus_browser_overlay(view) }
    })
    .await
}

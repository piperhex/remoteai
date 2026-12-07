//! Keep a manually opened WebView2 rendering only while a background screenshot needs it.
use super::{automation, BrowserError, Result, MAX_PREVIEW_EXTENT};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use tauri::{LogicalPosition, Rect, Webview};
use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller;

struct Capture {
    users: usize,
    background: bool,
}

// Placement and lease transitions run on command workers. Never hold this guard while waiting for a frame.
static CAPTURES: LazyLock<Mutex<HashMap<String, Capture>>> = LazyLock::new(Default::default);

pub(super) fn place(view: &Webview, bounds: Option<Rect>) -> Result<()> {
    let mut captures = CAPTURES.lock().map_err(|_| BrowserError::Unavailable)?;
    let capture = captures.get_mut(view.label());
    let background = bounds.is_none();
    if let Some(bounds) = bounds {
        view.set_bounds(bounds)
            .map_err(|_| BrowserError::Unavailable)?;
        view.show().map_err(|_| BrowserError::Unavailable)?;
    } else if capture.is_some() {
        view.set_position(LogicalPosition::new(-MAX_PREVIEW_EXTENT, 0.0))
            .map_err(|_| BrowserError::Unavailable)?;
    } else {
        view.hide().map_err(|_| BrowserError::Unavailable)?;
    }
    if let Some(capture) = capture {
        capture.background = background;
    }
    Ok(())
}

fn render_if_hidden(controller: &ICoreWebView2Controller) -> windows::core::Result<bool> {
    use windows::Win32::{
        Foundation::{HWND, RECT},
        UI::WindowsAndMessaging::{
            GetClientRect, SetWindowPos, SWP_NOACTIVATE, SWP_NOSIZE, SWP_NOZORDER, SWP_SHOWWINDOW,
        },
    };
    let mut visible = windows::core::BOOL::default();
    let mut child = HWND::default();
    let mut rect = RECT::default();
    // SAFETY: Called on the WebView2 apartment. Wry parents the controller to its child HWND.
    // Move and show that child atomically, retaining its viewport and keyboard focus in the host.
    unsafe {
        controller.IsVisible(&mut visible)?;
        if visible.as_bool() {
            return Ok(false);
        }
        controller.ParentWindow(&mut child)?;
        GetClientRect(child, &mut rect)?;
        SetWindowPos(
            child,
            None,
            -rect.right,
            0,
            0,
            0,
            SWP_NOACTIVATE | SWP_NOSIZE | SWP_NOZORDER | SWP_SHOWWINDOW,
        )?;
        controller.SetIsVisible(true)?;
    }
    Ok(true)
}

fn wake(view: &Webview) -> automation::Result<bool> {
    let (send, receive) = std::sync::mpsc::sync_channel(1);
    view.with_webview(move |native| {
        let _ = send.send(render_if_hidden(&native.controller()));
    })
    .map_err(|_| automation::Error::Unavailable)?;
    receive
        .recv()
        .map_err(|_| automation::Error::Unavailable)?
        .map_err(|_| automation::Error::Unavailable)
}

fn begin(view: &Webview) -> automation::Result<()> {
    let mut captures = CAPTURES
        .lock()
        .map_err(|_| automation::Error::Unavailable)?;
    if let Some(capture) = captures.get_mut(view.label()) {
        capture.users += 1;
    } else {
        captures.insert(
            view.label().to_owned(),
            Capture {
                users: 1,
                background: wake(view)?,
            },
        );
    }
    Ok(())
}

fn end(view: &Webview) -> automation::Result<()> {
    let mut captures = CAPTURES
        .lock()
        .map_err(|_| automation::Error::Unavailable)?;
    let capture = captures
        .get_mut(view.label())
        .ok_or(automation::Error::Unavailable)?;
    capture.users -= 1;
    if capture.users == 0 {
        let background = capture.background;
        captures.remove(view.label());
        if background {
            view.hide().map_err(|_| automation::Error::Unavailable)?;
        }
    }
    Ok(())
}

pub(super) async fn capture(view: Webview) -> automation::Result<Value> {
    let original = view.clone();
    tauri::async_runtime::spawn_blocking(move || begin(&original))
        .await
        .map_err(|_| automation::Error::Unavailable)??;
    let image = automation::capture_image(view.clone()).await;
    tauri::async_runtime::spawn_blocking(move || end(&view))
        .await
        .map_err(|_| automation::Error::Unavailable)??;
    Ok(json!({"image": image?}))
}

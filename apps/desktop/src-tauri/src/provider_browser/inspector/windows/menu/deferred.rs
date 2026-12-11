use std::{cell::RefCell, collections::HashMap};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use windows::core::Result;

struct Pending {
    core: ICoreWebView2,
    args: ICoreWebView2ContextMenuRequestedEventArgs,
    deferral: ICoreWebView2Deferral,
    target: (tauri::AppHandle, String),
    point: windows_sys::Win32::Foundation::POINT,
}

// Keep the tab reserved while tracking the popup. A touch hold and its synthesized right-click
// can both request a menu for the same selection, including inside TrackPopupMenuEx's event loop.
thread_local! { static PENDING: RefCell<HashMap<String, Option<Pending>>> = RefCell::default(); }

pub(super) fn schedule(
    core: ICoreWebView2,
    args: ICoreWebView2ContextMenuRequestedEventArgs,
    controller: &ICoreWebView2Controller,
    target: (tauri::AppHandle, String),
) -> Result<()> {
    // SAFETY: This is the WebView2 event's owning apartment. Its deferral retains the event until
    // after the callback returns; opening a modal popup inside the original callback is unsupported.
    let pending = unsafe {
        if PENDING.with(|queue| queue.borrow().contains_key(&target.1)) {
            return args.SetHandled(true);
        }
        let point = super::position::screen_point(controller, &args)?;
        let deferral = args.GetDeferral()?;
        args.SetHandled(true)?;
        Pending {
            core,
            deferral,
            args,
            target: target.clone(),
            point: windows_sys::Win32::Foundation::POINT {
                x: point.x,
                y: point.y,
            },
        }
    };
    let label = target.1;
    PENDING.with(|queue| queue.borrow_mut().insert(label.clone(), Some(pending)));
    // Tauri executes run_on_main_thread immediately when called on the UI thread, so enqueue from
    // a worker. The original COM callback must unwind before Windows starts the menu's message loop.
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(error) = target.0.run_on_main_thread(move || run(label)) {
            eprintln!("Browser context menu dispatch failed during shutdown: {error}");
        }
    });
    Ok(())
}

fn run(label: String) {
    let pending = PENDING.with(|queue| queue.borrow_mut().get_mut(&label).and_then(Option::take));
    let Some(pending) = pending else {
        return;
    };
    let result = super::context_menu(&pending.core, &pending.args, &pending.target, pending.point);
    if let Err(error) = &result {
        eprintln!("Browser context menu failed: {error}");
        // SAFETY: Restore the system menu on this same apartment if building our menu fails.
        if let Err(error) = unsafe { pending.args.SetHandled(false) } {
            eprintln!("Browser context menu fallback failed: {error}");
        }
    }
    // SAFETY: The native popup is closed; allow WebView2 to execute the selected original command.
    let completed = unsafe { pending.deferral.Complete() };
    PENDING.with(|queue| queue.borrow_mut().remove(&label));
    if let Err(error) = completed {
        eprintln!("Browser context menu completion failed: {error}");
        return;
    }
    // Capture starts only after the popup and its WebView2 deferral have both completed.
    if let Ok(Some(binding)) = result {
        crate::provider_browser::annotation::notify(&pending.target.0, &pending.target.1, binding);
    }
}

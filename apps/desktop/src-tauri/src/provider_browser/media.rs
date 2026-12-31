//! Media belongs to a page. Hiding a tab for a menu, drag or tab switch is not a browser dismissal.
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{Manager, ResourceId, ResourceTable, Webview, Window};

#[cfg(windows)]
mod windows;

/// Only closing the main window to the tray changes this flag. Ordinary focus loss
/// (for example, clicking another application) must leave playing tabs alone.
#[derive(Default)]
pub(crate) struct TrayState(AtomicBool);

#[derive(Clone, Copy, Default, PartialEq, Eq)]
struct Suspension {
    browser: bool,
    tray: bool,
}

impl tauri::Resource for Suspension {}

impl Suspension {
    fn blocked(self) -> bool {
        self.browser || self.tray
    }
}

fn current_state(resources: &ResourceTable) -> Option<(ResourceId, Suspension)> {
    resources.names().find_map(|(id, _)| {
        resources
            .get::<Suspension>(id)
            .ok()
            .map(|state| (id, *state))
    })
}

pub(super) fn browser_suspended(view: &Webview) -> bool {
    current_state(&view.resources_table()).is_some_and(|(_, state)| state.browser)
}

fn transition(
    resources: &mut ResourceTable,
    change: impl FnOnce(&mut Suspension),
    dispatch: impl FnOnce(bool) -> tauri::Result<()>,
) -> tauri::Result<()> {
    let current = current_state(resources);
    let before = current.map(|(_, state)| state).unwrap_or_default();
    let mut next = before;
    change(&mut next);
    if before == next {
        return Ok(());
    }
    // WebKit counts suspension requests. Only dispatch on the first block or last release.
    if before.blocked() != next.blocked() {
        dispatch(next.blocked())?;
    }
    if let Some((id, _)) = current {
        resources.replace(id, next);
    } else {
        resources.add(next);
    }
    Ok(())
}

/// Placement workers serialize each view's transitions. Read the latest tray state here
/// so a slow worker cannot undo a newer restore, or mute a tab moved to a detached window.
fn update(view: &Webview, browser: Option<bool>) {
    let change = |state: &mut Suspension| {
        if let Some(suspended) = browser {
            state.browser = suspended;
        }
        state.tray = view
            .try_state::<TrayState>()
            .is_some_and(|tray| tray.0.load(Ordering::Acquire) && view.window().label() == "main");
    };
    if let Err(error) = transition(&mut view.resources_table(), change, |blocked| {
        apply(view, blocked)
    }) {
        eprintln!("Browser media transition failed: {error}");
    }
}

pub(super) fn set_suspended(view: &Webview, suspended: bool) {
    update(view, Some(suspended));
}

/// The controller keeps its suspension across navigations. Serialize DOM updates with
/// placement workers so a late load callback cannot undo a newer dismissal or restore.
pub(super) fn sync_document(view: &Webview) {
    if !is_tab(view.label()) {
        return;
    }
    let view = view.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let resources = view.resources_table();
        if let Some((_, state)) = current_state(&resources) {
            // Never repeat WebKit's counted suspend/resume or WebView2's native mute here.
            control_players(&view, state.blocked());
        }
    });
}

/// A close-to-tray keeps the main renderer and all of its child views alive.
/// Detached browser windows and unrelated WebViews have independent lifetimes.
pub(crate) fn sync_tray(window: &Window, hidden: bool) {
    if window.state::<TrayState>().0.swap(hidden, Ordering::AcqRel) == hidden {
        return;
    }
    let window = window.clone();
    tauri::async_runtime::spawn_blocking(move || {
        for view in window.webviews() {
            if is_tab(view.label()) {
                update(&view, None);
            } else if hidden && view.label() == "main" {
                // Local video and audio files play in the shell, outside the native child views.
                if let Err(error) = view.eval(
                    "document.querySelectorAll('[data-file-preview-media]')\
                    .forEach(player => player.pause())",
                ) {
                    eprintln!("File preview pause failed: {error}");
                }
            }
        }
    });
}

fn is_tab(label: &str) -> bool {
    label
        .strip_prefix(super::LABEL_PREFIX)
        .or_else(|| label.strip_prefix(super::automation::LABEL_PREFIX))
        .is_some_and(|id| uuid::Uuid::parse_str(id).is_ok())
}

fn silence(view: &Webview) {
    set_suspended(view, true);
    // A displayed tab may still cover the shell while WebView2 tears down its controller.
    #[cfg(windows)]
    if let Err(error) = view.hide() {
        eprintln!("Browser hide before close failed: {error}");
    }
}

/// Closing a tab must not take its in-progress downloads with it.
pub(super) fn dismiss(view: &Webview) -> tauri::Result<()> {
    silence(view);
    #[cfg(windows)]
    return super::downloads::windows::owner::close(view, true);
    #[cfg(not(windows))]
    view.close()
}

/// Profile replacement and setup failures require immediate destruction.
pub(super) fn close(view: &Webview) -> tauri::Result<()> {
    silence(view);
    #[cfg(windows)]
    return super::downloads::windows::owner::close(view, false);
    #[cfg(not(windows))]
    view.close()
}

#[cfg(target_os = "macos")]
fn suspend_webkit(view: &Webview, suspended: bool) -> tauri::Result<()> {
    unsafe extern "C" {
        fn set_browser_media_suspended(view: *mut std::ffi::c_void, suspended: bool);
    }
    view.with_webview(move |native| {
        // SAFETY: Tauri lends the live WKWebView on the main thread for this call.
        unsafe { set_browser_media_suspended(native.inner(), suspended) };
    })
}

fn apply(view: &Webview, suspended: bool) -> tauri::Result<()> {
    #[cfg(target_os = "macos")]
    suspend_webkit(view, suspended)?;
    #[cfg(windows)]
    view.with_webview(move |native| {
        if let Err(error) = windows::mute(&native, suspended) {
            eprintln!("Browser tab mute unavailable: {error}");
        }
    })?;
    control_players(view, suspended);
    Ok(())
}

fn control_players(view: &Webview, suspended: bool) {
    let script = if suspended {
        "window.dispatchEvent(new Event('remoteai:pause-browser-media'))"
    } else {
        "window.dispatchEvent(new Event('remoteai:allow-browser-media'))"
    };
    // Navigation can reject evaluation. The load callback retries without changing native state.
    if let Err(error) = view.eval(script) {
        eprintln!("Browser player control unavailable: {error}");
    }
}

#[cfg(test)]
mod tests;

use super::{Error, Result};
use tauri::{LogicalSize, Rect, Webview};

const CAPTURE_SIZE: LogicalSize<f64> = LogicalSize::new(1000.0, 700.0);

/// On Windows the WRY container exists before its WebView2 controller, even if creation fails.
/// Give it no hit-testable pixels from the instant it is created.
#[cfg(windows)]
pub(super) fn host_bounds() -> Rect {
    Rect::default()
}

#[cfg(not(windows))]
pub(super) fn host_bounds() -> Rect {
    Rect {
        position: tauri::LogicalPosition::new(-32_768.0, 0.0).into(),
        size: CAPTURE_SIZE.into(),
    }
}

#[cfg(not(windows))]
pub(super) fn park(view: &Webview) -> Result<()> {
    view.set_bounds(host_bounds())
        .map_err(|_| Error::Unavailable)?;
    view.show().map_err(|_| Error::Unavailable)
}

#[cfg(windows)]
pub(super) fn park(view: &Webview) -> Result<()> {
    use std::{sync::mpsc, time::Duration};
    use windows::Win32::Foundation::{HWND, RECT};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOZORDER, SWP_SHOWWINDOW,
    };

    let scale = view
        .window()
        .scale_factor()
        .map_err(|_| Error::Unavailable)?;
    let size = CAPTURE_SIZE.to_physical::<i32>(scale);
    let (sender, receiver) = mpsc::channel();
    view.with_webview(move |native| {
        let controller = native.controller();
        // SAFETY: Tauri invokes this on the controller's UI thread. ParentWindow is this child
        // WebView's WRY container. Only its HWND is collapsed; the renderer keeps its capture size.
        let result = unsafe {
            let mut host = HWND::default();
            controller.ParentWindow(&mut host).and_then(|()| {
                let flags = SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_SHOWWINDOW;
                if SetWindowPos(host.0, std::ptr::null_mut(), 0, 0, 0, 0, flags) == 0 {
                    return Err(windows::core::Error::from_win32());
                }
                controller.SetBounds(RECT {
                    left: 0,
                    top: 0,
                    right: size.width,
                    bottom: size.height,
                })?;
                controller.SetIsVisible(true)
            })
        };
        // A timed-out caller no longer needs the result.
        let _ = sender.send(result);
    })
    .map_err(|_| Error::Unavailable)?;
    receiver
        .recv_timeout(Duration::from_secs(10))
        .map_err(|_| Error::Unavailable)?
        .map_err(|_| Error::Unavailable)
}

use std::{path::PathBuf, time::Duration};

use tauri::{
    AppHandle, LogicalSize, Manager, PhysicalPosition, PhysicalSize, Runtime, WebviewWindow,
    WindowEvent,
};
use tokio::sync::watch;

const MARGIN: f64 = 24.0;
const SAVE_DELAY: Duration = Duration::from_millis(300);
type Point = PhysicalPosition<i32>;
type Size = PhysicalSize<u32>;

#[cfg(windows)]
pub(super) fn set_bounds<R: Runtime>(
    window: &WebviewWindow<R>,
    point: Point,
    size: Size,
) -> tauri::Result<()> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, SWP_NOACTIVATE, SWP_NOCOPYBITS, SWP_NOZORDER,
    };
    let handle = window.hwnd()?.0;
    // A separate resize paints the bottom-anchored pet at the old origin for one frame.
    // SAFETY: This is our undecorated HWND. No buffer or pointer is retained after the call.
    let ok = unsafe {
        SetWindowPos(
            handle,
            std::ptr::null_mut(),
            point.x,
            point.y,
            size.width as i32,
            size.height as i32,
            SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOCOPYBITS,
        )
    };
    if ok == 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(())
}

#[cfg(not(windows))]
pub(super) fn set_bounds<R: Runtime>(
    window: &WebviewWindow<R>,
    point: Point,
    size: Size,
) -> tauri::Result<()> {
    window.set_size(size)?;
    window.set_position(point)
}

pub(super) fn fit_inside(point: Point, size: Size, origin: Point, screen: Size) -> Point {
    let limit = |start: i32, available: u32, requested: u32| {
        start.saturating_add_unsigned(available.saturating_sub(requested))
    };
    Point::new(
        point
            .x
            .clamp(origin.x, limit(origin.x, screen.width, size.width)),
        point
            .y
            .clamp(origin.y, limit(origin.y, screen.height, size.height)),
    )
}

pub(super) fn fit_size(size: Size, screen: Option<Size>) -> Size {
    screen.map_or(size, |screen| {
        Size::new(size.width.min(screen.width), size.height.min(screen.height))
    })
}

fn state_file<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<PathBuf> {
    Ok(app.path().app_data_dir()?.join("task-pet-position.json"))
}

pub(super) fn restore<R: Runtime>(
    window: &WebviewWindow<R>,
    size: LogicalSize<f64>,
) -> tauri::Result<()> {
    let app = window.app_handle();
    let saved: Option<(i32, i32)> = std::fs::read(state_file(app)?)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok());
    let preferred = match saved {
        Some((x, y)) => app.monitor_from_point(f64::from(x) - 1.0, f64::from(y) - 1.0)?,
        None => None,
    };
    let main_monitor = app
        .get_window("main")
        .and_then(|main| main.current_monitor().ok().flatten());
    let saved = saved.filter(|_| preferred.is_some());
    let Some(monitor) = preferred.or(main_monitor).or(app.primary_monitor()?) else {
        return Ok(());
    };
    let screen = monitor.work_area();
    let scale = monitor.scale_factor();
    let size = fit_size(size.to_physical::<u32>(scale), Some(screen.size));
    let margin = (MARGIN * scale).round() as i32;
    // The usage bubble initially occupies the bottom-right corner of the same work area.
    let (right, bottom) = saved.unwrap_or_else(|| {
        (
            screen.position.x + size.width as i32 + margin,
            screen.position.y + screen.size.height as i32 - margin,
        )
    });
    let point = Point::new(
        right.saturating_sub_unsigned(size.width),
        bottom.saturating_sub_unsigned(size.height),
    );
    let point = fit_inside(point, size, screen.position, screen.size);
    #[cfg(windows)]
    {
        super::canvas::place(window, point, size, scale)
    }
    #[cfg(not(windows))]
    {
        set_bounds(window, point, size)
    }
}

/// Coalesce native drag events and stop the persistence worker when the window is destroyed.
pub(super) fn remember_moves<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
    let path = state_file(window.app_handle())?;
    let (tx, mut rx) = watch::channel(Some((
        window.outer_position()?,
        window.inner_size()?,
        window.scale_factor()?,
    )));
    window.on_window_event(move |event| match event {
        WindowEvent::Moved(point) => tx.send_modify(|geometry| {
            if let Some((position, _, _)) = geometry {
                *position = *point;
            }
        }),
        WindowEvent::Resized(size) => tx.send_modify(|geometry| {
            if let Some((_, dimensions, _)) = geometry {
                *dimensions = *size;
            }
        }),
        WindowEvent::ScaleFactorChanged { scale_factor, .. } => tx.send_modify(|geometry| {
            if let Some((_, _, scale)) = geometry {
                *scale = *scale_factor;
            }
        }),
        WindowEvent::Destroyed => {
            tx.send_replace(None);
        }
        _ => {}
    });
    tauri::async_runtime::spawn(async move {
        while rx.changed().await.is_ok() {
            let Some((point, size, scale)) = *rx.borrow_and_update() else {
                break;
            };
            tokio::time::sleep(SAVE_DELAY).await;
            if rx.has_changed().unwrap_or(false) {
                continue;
            }
            let file = path.clone();
            match tauri::async_runtime::spawn_blocking(move || {
                save_corner(&file, point, size, scale)
            })
            .await
            {
                Ok(Ok(())) => {}
                Ok(Err(error)) => eprintln!("task pet position: {error}"),
                Err(error) => eprintln!("task pet position worker: {error}"),
            }
        }
    });
    Ok(())
}

pub(super) fn save<R: Runtime>(window: &WebviewWindow<R>) -> Result<(), String> {
    let point = window.outer_position().map_err(|error| error.to_string())?;
    let size = window.inner_size().map_err(|error| error.to_string())?;
    let path = state_file(window.app_handle()).map_err(|error| error.to_string())?;
    save_corner(
        &path,
        point,
        size,
        window.scale_factor().map_err(|e| e.to_string())?,
    )
}

fn save_corner(
    path: &std::path::Path,
    point: Point,
    size: Size,
    _scale: f64,
) -> Result<(), String> {
    #[cfg(windows)]
    let size = {
        let inset = super::canvas::inset(_scale);
        Size::new(
            size.width.saturating_sub(inset.width),
            size.height.saturating_sub(inset.height),
        )
    };
    let corner = (
        point.x.saturating_add_unsigned(size.width),
        point.y.saturating_add_unsigned(size.height),
    );
    crate::storage::write_json_atomic(path, &serde_json::json!(corner))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expanded_list_stays_on_a_secondary_screen_with_a_negative_origin() {
        let fitted = fit_inside(
            Point::new(-2000, -20),
            Size::new(410, 420),
            Point::new(-1920, 0),
            Size::new(1920, 1040),
        );
        assert_eq!(fitted, Point::new(-1920, 0));
        let fitted = fit_inside(
            Point::new(-20, 1010),
            Size::new(410, 420),
            Point::new(-1920, 0),
            Size::new(1920, 1040),
        );
        assert_eq!(fitted, Point::new(-410, 620));
    }
}

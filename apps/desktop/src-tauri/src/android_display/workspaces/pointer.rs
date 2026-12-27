//! Hit-test native client areas on captured pointer events. There is no idle cursor polling.
use super::coordinates::Units;
use super::*;
use remoteai_android_display::workspace::{Grab, Hit, Point};

pub(super) type Pixel = (i32, i32);

#[derive(Clone, Copy)]
pub(super) struct Motion {
    pub cursor: Pixel,
    pub grab: Grab,
    pub use_cursor: bool,
    pub original: Option<Pixel>,
    pub maximized: bool,
    pub free: bool,
    pub drop: bool,
}

fn origin<R: Runtime>(view: &Window<R>) -> Result<Pixel> {
    if wayland() {
        return Ok((0, 0));
    }
    let origin = view.inner_position().map_err(|_| Error::Unavailable)?;
    Ok((origin.x, origin.y))
}

fn contains<R: Runtime>(app: &AppHandle<R>, cursor: Pixel) -> bool {
    app.available_monitors().is_ok_and(|screens| {
        screens.iter().any(|m| {
            let size = m.size();
            let p = m.position();
            let units = Units::monitor(m.scale_factor());
            let (x, y) = units.desktop((p.x, p.y));
            (0..units.extent(size.width)).contains(&(i64::from(cursor.0) - i64::from(x)))
                && (0..units.extent(size.height)).contains(&(i64::from(cursor.1) - i64::from(y)))
        })
    })
}

#[cfg(windows)]
fn primary_pressed() -> bool {
    use windows_sys::Win32::UI::{
        Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON},
        WindowsAndMessaging::{GetSystemMetrics, SM_SWAPBUTTON},
    };
    // SAFETY: Both calls take scalar values. Check only the primary button at drag start.
    unsafe {
        let button = if GetSystemMetrics(SM_SWAPBUTTON) == 0 {
            VK_LBUTTON
        } else {
            VK_RBUTTON
        };
        GetAsyncKeyState(i32::from(button)) < 0
    }
}

#[cfg(not(windows))]
fn primary_pressed() -> bool {
    false
}

fn cursor<R: Runtime>(
    view: &Window<R>,
    point: &Point,
    last: Option<Motion>,
) -> Result<(Pixel, bool)> {
    let position = Units::window(view).desktop(point.physical(origin(view)?)?);
    if wayland() || !point.mouse {
        return Ok((position, false));
    }
    // Normalize the real cursor independently of the source's changing DPI.
    // Pen/touch events can have a separate cursor, so keep their captured coordinate stream.
    let Ok(mouse) = view.cursor_position() else {
        return Ok((position, false));
    };
    let desktop = Units::cursor(view).desktop((mouse.x.round() as i32, mouse.y.round() as i32));
    let mouse_pointer = last.map_or_else(
        || {
            primary_pressed()
                || (position.0.abs_diff(desktop.0) <= 12 && position.1.abs_diff(desktop.1) <= 12)
        },
        |last| last.use_cursor,
    );
    Ok(if mouse_pointer {
        (desktop, true)
    } else {
        (position, false)
    })
}

fn at<R: Runtime>(
    app: &AppHandle<R>,
    request: &Command,
    layout: &WorkspaceManager,
    position: Pixel,
) -> Result<Option<Hit>> {
    let Action::Drag { point, .. } = &request.action else {
        return Err(Error::Invalid);
    };
    let floating = layout.drag.as_ref().and_then(|d| d.floating.as_ref());
    // A previously offered dock can disappear before Destroyed, a page
    // navigation or a minimization reaches the source. Do not reinterpret
    // the user's merge as a request to create another window.
    let mut expected = layout
        .drag
        .as_ref()
        .and_then(|drag| drag.hit.as_ref())
        .map(|hit| hit.target.as_str())
        .filter(|target| *target != request.actor);
    // Other windows take precedence over the moving, single-tab source.
    let mut candidates = Vec::new();
    for dock in &request.docks {
        let source = dock.window == request.actor;
        let Ok(workspace) = layout.view(&dock.window) else {
            continue;
        };
        if Some(&dock.window) == floating || (wayland() && !source) || workspace.fullscreen {
            continue;
        }
        let Ok(view) = resolve(app, &dock.window) else {
            continue;
        };
        if !view.is_visible().unwrap_or(false) || view.is_minimized().unwrap_or(true) {
            continue;
        }
        let Ok(start) = origin(&view) else {
            continue;
        };
        if expected == Some(dock.window.as_str()) {
            expected = None;
        }
        if let Some(hit) = dock.hit(
            start,
            Units::window(&view).physical(position),
            source,
            point,
        ) {
            candidates.push((view, hit));
        }
    }
    if expected.is_some() {
        return Err(Error::Unavailable);
    }
    #[cfg(windows)]
    if let Some(front) = front_window(position) {
        if let Some((_, hit)) = candidates
            .iter()
            .find(|(view, _)| view.hwnd().is_ok_and(|hwnd| hwnd.0 as usize == front))
        {
            return Ok(Some(hit.clone()));
        }
    }
    Ok(candidates
        .into_iter()
        .max_by_key(|(view, _)| view.is_focused().unwrap_or(false))
        .map(|(_, hit)| hit))
}

#[cfg(windows)]
fn front_window(position: Pixel) -> Option<usize> {
    use windows_sys::Win32::{
        Foundation::POINT,
        UI::WindowsAndMessaging::{GetAncestor, WindowFromPoint, GA_ROOT},
    };
    // SAFETY: Both calls use value arguments. No HWND is retained or dereferenced.
    let root = unsafe {
        GetAncestor(
            WindowFromPoint(POINT {
                x: position.0,
                y: position.1,
            }),
            GA_ROOT,
        )
    };
    (!root.is_null()).then_some(root as usize)
}

pub(super) fn track<R: Runtime>(
    app: &AppHandle<R>,
    request: &Command,
    scene: &Scene,
) -> Result<(Option<Motion>, Option<Hit>)> {
    let Action::Drag { point, drop, .. } = &request.action else {
        return Ok((None, None));
    };
    if request.docks.len() > 513 {
        return Err(Error::Invalid);
    }
    let source = resolve(app, &request.actor)?;
    if !source.is_visible().unwrap_or(false) || source.is_minimized().unwrap_or(true) {
        return Err(Error::Unavailable);
    }
    let (cursor, use_cursor) = cursor(&source, point, scene.motion)?;
    let hit = at(app, request, &scene.layout, cursor)?;
    if hit.is_none() && wayland() {
        return Err(Error::DragUnavailable);
    }
    if hit.is_none() && *drop && !contains(app, cursor) {
        return Err(Error::Unavailable);
    }
    let original = scene.motion.and_then(|m| m.original).or_else(|| {
        source
            .outer_position()
            .ok()
            .map(|p| Units::window(&source).desktop((p.x, p.y)))
    });
    let maximized = scene
        .motion
        .map_or_else(|| source.is_maximized().unwrap_or(false), |m| m.maximized);
    Ok((
        Some(Motion {
            cursor,
            grab: point.grab,
            use_cursor,
            original,
            maximized,
            free: hit.is_none(),
            drop: *drop,
        }),
        hit,
    ))
}

pub(super) fn restore<R: Runtime>(view: &Window<R>, initial: Motion) -> Result<()> {
    #[cfg(windows)]
    crate::webview_windows::set_drag_visibility(view, true).map_err(|_| Error::Unavailable)?;
    if let Some(point) = initial.original {
        position(view, point, false)?;
    }
    if initial.maximized {
        view.maximize().map_err(|_| Error::Unavailable)?;
    }
    Ok(())
}

/// Keep the grab point on the tab strip on the destination monitor.
pub(super) fn anchor<R: Runtime>(window: &Window<R>, motion: Motion) -> Pixel {
    let cursor = motion.cursor;
    let frame = window
        .inner_position()
        .ok()
        .zip(window.outer_position().ok());
    let backing = window.scale_factor().unwrap_or(1.);
    let (left, top) = frame.map_or((0., 0.), |(inner, outer)| {
        (
            f64::from(inner.x - outer.x) / backing,
            f64::from(inner.y - outer.y) / backing,
        )
    });
    let scale = if cfg!(windows) {
        window
            .app_handle()
            .monitor_from_point(cursor.0 as f64, cursor.1 as f64)
            .ok()
            .flatten()
            .map_or(1., |monitor| monitor.scale_factor())
    } else {
        1.
    };
    // The first tab in a detached strip starts at its padded client origin.
    let x = (left + 8. + motion.grab.x) * scale;
    let y = (top + 6. + motion.grab.y) * scale;
    (
        cursor.0.saturating_sub(x.round() as i32),
        cursor.1.saturating_sub(y.round() as i32),
    )
}

#[cfg(windows)]
pub(super) fn position<R: Runtime>(window: &Window<R>, point: Pixel, show: bool) -> Result<()> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, HWND_TOP, SWP_NOACTIVATE, SWP_NOSIZE, SWP_NOZORDER,
    };
    let hwnd = window.hwnd().map_err(|_| Error::Unavailable)?;
    let flags = SWP_NOSIZE | SWP_NOACTIVATE | if show { 0 } else { SWP_NOZORDER };
    // SAFETY: The app owns the window. SetWindowPos consumes physical coordinates synchronously.
    let ok = unsafe { SetWindowPos(hwnd.0, HWND_TOP, point.0, point.1, 0, 0, flags) };
    if ok == 0 {
        return Err(Error::Unavailable);
    }
    // The provisional window is built with focused(false). Show it through Tao so the
    // next cursor, title bar or always-on-top update preserves its VISIBLE flag.
    if show && !window.is_visible().map_err(|_| Error::Unavailable)? {
        window.show().map_err(|_| Error::Unavailable)?;
    }
    Ok(())
}

#[cfg(not(windows))]
pub(super) fn position<R: Runtime>(window: &Window<R>, point: Pixel, show: bool) -> Result<()> {
    if !wayland() {
        window
            .set_position(coordinates::position(point))
            .map_err(|_| Error::Unavailable)?;
    }
    if show {
        window.show().map_err(|_| Error::Unavailable)?;
    }
    Ok(())
}

//! Desktop position and logical inner size. Never persist the provisional drag shell.
use super::coordinates::Units;
use super::*;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::{LogicalSize, Monitor, WebviewWindow};

pub(super) const DEFAULT_SIZE: (f64, f64) = (680., 760.);
pub(super) const MIN_SIZE: (f64, f64) = (390., 300.);

#[derive(Debug, Clone, Copy, Deserialize, Serialize)]
pub(super) struct Bounds {
    pub x: i32,
    pub y: i32,
    width: f64,
    height: f64,
    maximized: bool,
}

fn path<R: Runtime>(app: &AppHandle<R>, slot: u32) -> Option<PathBuf> {
    app.path()
        .app_local_data_dir()
        .ok()
        .map(|base| base.join(format!("android-display-{slot}.json")))
}

impl Bounds {
    pub fn capture<R: Runtime>(view: &Window<R>) -> Option<Self> {
        if view.is_minimized().ok()? || view.is_fullscreen().ok()? {
            return None;
        }
        let scale = view.scale_factor().ok()?;
        let (x, y) = if wayland() {
            (0, 0)
        } else {
            let pos = view.outer_position().ok()?;
            Units::monitor(scale).desktop((pos.x, pos.y))
        };
        // GTK can include client-side decorations and shadows in Tao's inner_size.
        // Restoring that as the content size makes the window grow on every move.
        let client = if cfg!(target_os = "linux") {
            view.get_webview(view.label())?.size().ok()?
        } else {
            view.inner_size().ok()?
        };
        if client.width == 0 || client.height == 0 {
            return None;
        }
        let size = client.to_logical::<f64>(scale);
        Some(Self {
            x,
            y,
            width: size.width,
            height: size.height,
            maximized: view.is_maximized().ok()?,
        })
    }

    pub fn restore<R: Runtime>(self, view: &WebviewWindow<R>, position: bool) -> tauri::Result<()> {
        view.set_size(LogicalSize::new(self.width, self.height))?;
        if position && !wayland() {
            view.set_position(coordinates::position((self.x, self.y)))?;
        }
        if position && self.maximized {
            view.maximize()?;
        }
        Ok(())
    }

    fn read<R: Runtime>(app: &AppHandle<R>, slot: u32) -> Option<Self> {
        let data = std::fs::read(path(app, slot)?).ok()?;
        let saved: Self = serde_json::from_slice(&data).ok()?;
        (saved.width.is_finite() && saved.height.is_finite()).then_some(saved)
    }

    fn on_monitor(&self, monitor: &Monitor) -> bool {
        let area = monitor.work_area();
        let units = Units::monitor(monitor.scale_factor());
        let (left, top) = units.desktop((area.position.x, area.position.y));
        let dx = i64::from(self.x) - i64::from(left);
        let dy = i64::from(self.y) - i64::from(top);
        (-32..units.extent(area.size.width) - 64).contains(&dx)
            && (-16..units.extent(area.size.height) - 36).contains(&dy)
    }

    pub fn load<R: Runtime>(view: &WebviewWindow<R>, slot: u32) -> Option<Self> {
        let app = view.app_handle();
        let saved = Self::read(app, slot);
        let monitors = app.available_monitors().ok()?;
        let previous = saved
            .filter(|_| !wayland())
            .and_then(|b| monitors.iter().find(|m| b.on_monitor(m)));
        let current = view.current_monitor().ok().flatten();
        let monitor = previous.or(current.as_ref()).or_else(|| monitors.first())?;
        let area = monitor.work_area();
        let scale = monitor.scale_factor();
        let size = area.size.to_logical::<f64>(scale);
        let units = Units::monitor(scale);
        let origin = units.desktop((area.position.x, area.position.y));
        let saved = saved.filter(|_| wayland() || previous.is_some());
        Some(Self::fit(saved, origin, size, units.desktop_scale(scale)))
    }

    // Center using the requested size. A hidden GTK window can report zero
    // until its first allocation, putting its top-left corner at screen center.
    fn fit(saved: Option<Self>, origin: (i32, i32), area: LogicalSize<f64>, scale: f64) -> Self {
        let (left, top) = origin;
        let (width, height) = saved.map_or(DEFAULT_SIZE, |b| (b.width, b.height));
        let width = width.clamp(MIN_SIZE.0, (area.width - 20.).max(MIN_SIZE.0));
        let height = height.clamp(MIN_SIZE.1, (area.height - 60.).max(MIN_SIZE.1));
        let dx = ((area.width - width - 16.) * scale).max(0.) as i32;
        let dy = ((area.height - height - 48.) * scale).max(0.) as i32;
        Self {
            x: saved.map_or_else(
                || left.saturating_add(dx / 2),
                |b| b.x.clamp(left, left.saturating_add(dx)),
            ),
            y: saved.map_or_else(
                || top.saturating_add(dy / 2),
                |b| b.y.clamp(top, top.saturating_add(dy)),
            ),
            width,
            height,
            maximized: saved.is_some_and(|b| b.maximized),
        }
    }

    fn write<R: Runtime>(self, app: &AppHandle<R>, slot: u32) -> std::io::Result<()> {
        let Some(path) = path(app, slot) else {
            return Ok(());
        };
        let Some(parent) = path.parent() else {
            return Ok(());
        };
        std::fs::create_dir_all(parent)?;
        let file = tempfile::NamedTempFile::new_in(parent)?;
        serde_json::to_writer(&file, &self)?;
        file.persist(path)?;
        Ok(())
    }
}

/// Coalesce resize bursts without blocking the OS message thread.
pub(super) fn remember<R: Runtime>(
    app: &AppHandle<R>,
    key: &WindowKey,
    generation: &Arc<AtomicU64>,
) {
    let revision = generation.fetch_add(1, Ordering::Relaxed) + 1;
    let current = generation.clone();
    let key = key.clone();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(220)).await;
        if current.load(Ordering::Relaxed) == revision {
            tauri::async_runtime::spawn_blocking(move || save(&app, &key));
        }
    });
}

pub(super) fn save<R: Runtime>(app: &AppHandle<R>, key: &WindowKey) {
    let branch = app.state::<Registry>().get(&key.scope);
    let Ok(mut state) = branch.lock() else {
        return;
    };
    save_current(app, &mut state, &key.id);
}

/// Run on the blocking worker in scene order. A delayed resize must never overwrite
/// a newer placement or record the temporary position of a captured window.
pub(super) fn save_current<R: Runtime>(app: &AppHandle<R>, state: &mut Scene, id: &str) {
    if id == MAIN || state.layout.drag.is_some() {
        return;
    }
    let Ok(view) = state.layout.view(id) else {
        return;
    };
    if view.fullscreen
        || view.tabs.is_empty()
        || state
            .layout
            .pending
            .as_ref()
            .is_some_and(|p| p.source == id)
    {
        return;
    }
    let Ok(window) = resolve(app, id) else {
        return;
    };
    let Some(mut bounds) = Bounds::capture(&window) else {
        return;
    };
    if bounds.maximized {
        // The first frame can arrive in a restored, already maximized window.
        // Keep the normal bounds on disk until an actual resize supplies new ones.
        let Some(previous) = state.sizes.get(id) else {
            return;
        };
        bounds = Bounds {
            maximized: true,
            ..*previous
        };
    }
    if state.sizes.get(id).is_some_and(|last| last.same(&bounds)) {
        return;
    }
    if let Err(err) = bounds.write(app, view.number) {
        eprintln!("Android window placement unavailable: {err}");
    } else {
        state.sizes.insert(id.to_owned(), bounds);
    }
}

impl Bounds {
    fn same(&self, other: &Self) -> bool {
        self.x == other.x
            && self.y == other.y
            && self.width == other.width
            && self.height == other.height
            && self.maximized == other.maximized
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hidden_window_uses_requested_size_when_centered() {
        let screen = LogicalSize::new(2048., 1100.);
        let bounds = Bounds::fit(None, (0, 0), screen, 1.);
        assert_eq!((bounds.x, bounds.y), (676, 146));
        assert_eq!((bounds.width, bounds.height), DEFAULT_SIZE);
        assert!(bounds.same(&Bounds::fit(Some(bounds), (0, 0), screen, 1.)));
    }

    #[test]
    fn resized_work_area_fits_both_axes_on_a_negative_origin_monitor() {
        let screen = LogicalSize::new(640., 540.);
        let origin = (-960, 60);
        let mut bounds = Bounds::fit(None, origin, screen, 1.5);
        assert_eq!((bounds.width, bounds.height), (620., 480.));
        bounds.x = -10;
        bounds.y = 0;
        bounds.maximized = true;
        let restored = Bounds::fit(Some(bounds), origin, screen, 1.5);
        assert_eq!((restored.x, restored.y), (-954, 60));
        assert!(restored.maximized);
    }
}

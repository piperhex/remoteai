//! Windows exposes a single physical desktop. Cocoa and GTK use a logical
//! desktop, while Tao scales each window, display and cursor independently.
//! Move and remember windows in desktop units. Hit-test in the target's pixels.
use super::pointer::Pixel;
use tauri::{LogicalPosition, PhysicalPosition, Position, Runtime, Window};

#[derive(Clone, Copy)]
pub(super) struct Units(f64);

impl Units {
    pub(super) fn monitor(scale: f64) -> Self {
        Self(if cfg!(windows) || !scale.is_finite() || scale <= 0. {
            1.
        } else {
            scale
        })
    }

    pub(super) fn window<R: Runtime>(view: &Window<R>) -> Self {
        if cfg!(windows) {
            return Self(1.);
        }
        Self::monitor(view.scale_factor().unwrap_or(1.))
    }

    pub(super) fn cursor<R: Runtime>(view: &Window<R>) -> Self {
        if cfg!(windows) {
            return Self(1.);
        }
        let primary = view.primary_monitor().ok().flatten();
        Self::monitor(primary.map_or(1., |m| m.scale_factor()))
    }

    pub(super) fn desktop(self, (x, y): Pixel) -> Pixel {
        (
            (f64::from(x) / self.0).round() as i32,
            (f64::from(y) / self.0).round() as i32,
        )
    }

    pub(super) fn physical(self, (x, y): Pixel) -> Pixel {
        (
            (f64::from(x) * self.0).round() as i32,
            (f64::from(y) * self.0).round() as i32,
        )
    }

    pub(super) fn extent(self, size: u32) -> i64 {
        (f64::from(size) / self.0).round() as i64
    }

    pub(super) fn desktop_scale(self, backing_scale: f64) -> f64 {
        backing_scale / self.0
    }
}

pub(super) fn position((x, y): Pixel) -> Position {
    if cfg!(windows) {
        PhysicalPosition::new(x, y).into()
    } else {
        LogicalPosition::new(f64::from(x), f64::from(y)).into()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use remoteai_android_display::workspace::{Dock, Grab, Point};

    #[test]
    fn cursor_and_target_can_have_different_backing_scales() {
        let main = Units(2.);
        let other = Units(1.25);
        let dock = Dock {
            window: "target".into(),
            left: 40.,
            top: 4.,
            width: 300.,
            height: 32.,
            scale: 1.25,
            centers: vec![100., 180., 260.],
        };
        let cursor = main.desktop((-1600, 120));
        let origin = other.physical((-960, 40));
        let point = Point {
            x: 0.,
            y: 0.,
            scale: 2.,
            mouse: true,
            grab: Grab::default(),
            slot: None,
        };
        let hit = dock
            .hit(origin, other.physical(cursor), false, &point)
            .unwrap();
        assert_eq!(hit.index, 1);
        assert_eq!(hit.x, 120);
        assert_eq!(other.desktop(origin), (-960, 40));
        assert_eq!(main.extent(3840), 1920);
    }
}

//! Quartz reports global points. The Android pointer is drawn separately in video pixels.
use super::Cursor;
use crate::remote_desktop::{displays::Bounds, macos, monitors::Monitor};

#[derive(Default)]
pub(in crate::remote_desktop::stream::tablet) struct Sampler {
    last: Option<Cursor>,
}

impl Sampler {
    pub(in crate::remote_desktop::stream::tablet) fn read(
        &mut self,
        display: &Monitor,
        _images: bool,
    ) -> Cursor {
        let Ok(point) = macos::cursor_position() else {
            return self.last.clone().unwrap_or(Cursor::HIDDEN);
        };
        let cursor = position(
            display.bounds,
            (display.info.width, display.info.height),
            point,
        );
        self.last = Some(cursor.clone());
        cursor
    }
}

fn position(bounds: Bounds, pixels: (u32, u32), point: (f64, f64)) -> Cursor {
    let x = point.0 - f64::from(bounds.x);
    let y = point.1 - f64::from(bounds.y);
    if !(0.0..f64::from(bounds.width)).contains(&x) || !(0.0..f64::from(bounds.height)).contains(&y)
    {
        return Cursor::HIDDEN;
    }
    Cursor {
        x: (x * f64::from(pixels.0) / f64::from(bounds.width)) as i32,
        y: (y * f64::from(pixels.1) / f64::from(bounds.height)) as i32,
        shape: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scales_quartz_points_and_hides_the_pointer_on_adjacent_displays() {
        let bounds = Bounds {
            x: -1068,
            y: 40,
            width: 1068,
            height: 1600,
        };
        let at = |x, y| position(bounds, (2136, 3200), (x, y));
        let p = at(-534.0, 840.0);
        assert_eq!((p.x, p.y), (1068, 1600));
        assert!(at(0.0, 841.0) == Cursor::HIDDEN);
        assert!(at(-400.0, 39.0) == Cursor::HIDDEN);
        assert!(at(-20.0, 1640.0) == Cursor::HIDDEN);
    }
}

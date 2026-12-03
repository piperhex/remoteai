//! Keep the WebView2 surface stationary when a panel opens. The HWND region controls
//! painting and hit testing, so the reserved panel space is click-through when closed.
use super::{dimensions, placement};
use tauri::{LogicalSize, Manager, PhysicalPosition, PhysicalSize, Runtime, WebviewWindow};
use windows_sys::Win32::{
    Foundation::RECT,
    Graphics::Gdi::{CreateRectRgn, DeleteObject, GetWindowRgnBox, SetWindowRgn, SIMPLEREGION},
};

const X: f64 = dimensions::PANEL_WIDTH - dimensions::STATUS_MIN_WIDTH;
const Y: f64 = dimensions::PANEL_HEIGHT;
type Point = PhysicalPosition<i32>;
type Size = PhysicalSize<u32>;

pub(super) fn url() -> String {
    format!("task-pet.html?insetX={X}&insetY={Y}#task-pet")
}

pub(super) fn inset(scale: f64) -> Size {
    LogicalSize::new(X, Y).to_physical(scale)
}

pub(super) fn frame(compact: Size, inset: Size) -> Size {
    Size::new(
        compact.width + 2 * inset.width,
        compact.height + 2 * inset.height,
    )
}

pub(super) fn place<R: Runtime>(
    window: &WebviewWindow<R>,
    point: Point,
    compact: Size,
    scale: f64,
) -> tauri::Result<()> {
    let inset = inset(scale);
    let origin = Point::new(point.x - inset.width as i32, point.y - inset.height as i32);
    placement::set_bounds(window, origin, frame(compact, inset))
}

pub(super) fn update<R: Runtime>(
    window: &WebviewWindow<R>,
    compact: LogicalSize<f64>,
    expanded: bool,
) -> tauri::Result<super::PanelLayout> {
    let scale = window.scale_factor()?;
    let inset = inset(scale);
    let origin = window.outer_position()?;
    let current = window.inner_size()?;
    let compact = compact.to_physical::<u32>(scale);
    let target = frame(compact, inset);
    let center = Point::new(
        origin.x + current.width as i32 / 2,
        origin.y + current.height as i32 / 2,
    );
    let monitor = window
        .app_handle()
        .monitor_from_point(center.x.into(), center.y.into())?;
    let mut point = Point::new(
        origin.x + current.width as i32 - inset.width as i32 - compact.width as i32,
        origin.y + current.height as i32 - inset.height as i32 - compact.height as i32,
    );
    if current != target {
        if let Some(area) = monitor.as_ref().map(|m| m.work_area()) {
            point = placement::fit_inside(point, compact, area.position, area.size);
        }
        place(window, point, compact, scale)?;
    }
    let extra = (dimensions::PANEL_WIDTH * scale).round() as i32 - compact.width as i32;
    let fallback = super::PanelLayout {
        available: Y,
        ..Default::default()
    };
    let layout = monitor.map_or(fallback, |m| {
        let area = m.work_area();
        let above = point.y - area.position.y;
        let below = area.position.y + area.size.height as i32 - point.y - compact.height as i32;
        super::PanelLayout {
            below: above < inset.height as i32 && below > above,
            align_left: point.x - area.position.x < extra,
            available: f64::from(above.max(below).max(0)) / scale,
        }
    });
    let rect = visible_rect(compact, inset, expanded.then_some(&layout), extra);
    clip(window, rect)?;
    Ok(layout)
}

fn visible_rect(
    compact: Size,
    inset: Size,
    panel: Option<&super::PanelLayout>,
    extra: i32,
) -> [i32; 4] {
    let mut rect = [
        inset.width as i32,
        inset.height as i32,
        (inset.width + compact.width) as i32,
        (inset.height + compact.height) as i32,
    ];
    if let Some(layout) = panel {
        if layout.below {
            rect[3] += inset.height as i32;
        } else {
            rect[1] -= inset.height as i32;
        }
        if layout.align_left {
            rect[2] += extra;
        } else {
            rect[0] -= extra;
        }
    }
    rect
}

fn clip<R: Runtime>(
    window: &WebviewWindow<R>,
    [left, top, right, bottom]: [i32; 4],
) -> tauri::Result<()> {
    let hwnd = window.hwnd()?.0;
    // SAFETY: SetWindowRgn takes ownership on success. On failure we still own the HRGN.
    unsafe {
        let mut current = RECT::default();
        if GetWindowRgnBox(hwnd, &mut current) == SIMPLEREGION
            && [current.left, current.top, current.right, current.bottom]
                == [left, top, right, bottom]
        {
            return Ok(());
        }
        let region = CreateRectRgn(left, top, right, bottom);
        if region.is_null() {
            return Err(std::io::Error::last_os_error().into());
        }
        if SetWindowRgn(hwnd, region, 1) == 0 {
            let error = std::io::Error::last_os_error();
            DeleteObject(region);
            return Err(error.into());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn panels_extend_the_hit_region_while_the_pet_stays_in_its_compact_rectangle() {
        let compact = Size::new(210, 346);
        let inset = inset(1.0);
        assert_eq!(frame(compact, inset), Size::new(594, 842));
        assert_eq!(
            visible_rect(compact, inset, None, 118),
            [192, 248, 402, 594]
        );
        let above = super::super::PanelLayout::default();
        assert_eq!(
            visible_rect(compact, inset, Some(&above), 118),
            [74, 0, 402, 594]
        );
        let below = super::super::PanelLayout {
            below: true,
            align_left: true,
            ..above
        };
        assert_eq!(
            visible_rect(compact, inset, Some(&below), 118),
            [192, 248, 520, 842]
        );
    }
}

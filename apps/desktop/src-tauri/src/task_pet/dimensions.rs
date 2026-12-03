use tauri::LogicalSize;

const DEFAULT_PERCENT: u16 = 150;
const PORTRAIT: (f64, f64) = (70.0, 76.0);
pub(super) const STATUS_MIN_WIDTH: f64 = 136.0;
const STATUS_HEIGHT: f64 = 60.0;
const USAGE_MIN_WIDTH: f64 = 184.0;
const USAGE_HEIGHT: f64 = 84.0;
const COMPACT_PADDING: (f64, f64) = (26.0, 12.0);
pub(super) const PANEL_WIDTH: f64 = 328.0;
pub(super) const PANEL_HEIGHT: f64 = 248.0;

pub(super) fn window_size(
    percent: Option<u16>,
    expanded: bool,
    usage: bool,
) -> Result<LogicalSize<f64>, &'static str> {
    let percent = percent.unwrap_or(DEFAULT_PERCENT);
    if !matches!(percent, 100 | 150 | 200 | 250) {
        return Err(super::WINDOW_ERROR);
    }
    let scale = f64::from(percent) / 100.0;
    let minimum_width = if usage {
        USAGE_MIN_WIDTH
    } else {
        STATUS_MIN_WIDTH
    };
    let width = (PORTRAIT.0 * scale).max(minimum_width) + COMPACT_PADDING.0;
    let height = PORTRAIT.1 * scale
        + STATUS_HEIGHT
        + COMPACT_PADDING.1
        + if usage { USAGE_HEIGHT } else { 0.0 };
    Ok(if expanded {
        LogicalSize::new(width.max(PANEL_WIDTH), height + PANEL_HEIGHT)
    } else {
        LogicalSize::new(width, height)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scales_the_pet_and_reserves_space_for_the_unscaled_panel() {
        assert_eq!(
            window_size(None, false, false),
            Ok(LogicalSize::new(162.0, 186.0))
        );
        assert_eq!(
            window_size(Some(100), false, false),
            Ok(LogicalSize::new(162.0, 148.0))
        );
        assert_eq!(
            window_size(Some(200), false, false),
            Ok(LogicalSize::new(166.0, 224.0))
        );
        assert_eq!(
            window_size(Some(250), true, false),
            Ok(LogicalSize::new(328.0, 510.0))
        );
        assert!(window_size(Some(135), false, false).is_err());
    }

    #[test]
    fn reserves_usage_space_only_when_enabled() {
        assert_eq!(
            window_size(Some(100), false, true),
            Ok(LogicalSize::new(210.0, 232.0))
        );
        assert_eq!(
            window_size(Some(200), false, true),
            Ok(LogicalSize::new(210.0, 308.0))
        );
        assert_eq!(
            window_size(Some(250), true, true),
            Ok(LogicalSize::new(328.0, 594.0))
        );
    }
}

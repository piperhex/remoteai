//! A trusted, same-origin popup hosts React portals above native browser children.
//! Web pages never receive the popup's opening ticket or application IPC access.
use serde::Deserialize;
use tauri::{Manager, Webview};
use uuid::Uuid;

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
use macos as platform;
#[cfg(target_os = "macos")]
pub(super) use macos::{initial_window_url, page_attached};
#[cfg(windows)]
mod windows;
#[cfg(windows)]
use windows as platform;

#[repr(C)]
#[derive(Clone, Copy, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Region {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Placement {
    regions: Vec<Region>,
    scale: f64,
}

impl Placement {
    fn valid(&self) -> bool {
        self.regions.len() <= 128
            && self.scale.is_finite()
            && (0.5..=8.0).contains(&self.scale)
            && self.regions.iter().all(|region| {
                [region.x, region.y, region.width, region.height]
                    .iter()
                    .all(|value| value.is_finite() && (0.0..=32_768.0).contains(value))
            })
    }
}

fn owner(webview: Webview, window_id: Option<Uuid>) -> Result<Webview, String> {
    if webview.label() != "main" {
        return Err("market.invalid".into());
    }
    let Some(id) = window_id else {
        return Ok(webview);
    };
    webview
        .app_handle()
        .get_webview(&format!("{}{id}", super::tab_windows::PREFIX))
        .ok_or_else(|| "market.browserFailed".into())
}

#[tauri::command]
pub(crate) async fn browser_overlay_prepare(
    webview: Webview,
    window_id: Option<Uuid>,
) -> Result<Option<String>, String> {
    let _owner = owner(webview, window_id)?;
    #[cfg(any(windows, target_os = "macos"))]
    return platform::prepare(_owner).await.map(Some);
    #[cfg(not(any(windows, target_os = "macos")))]
    Ok(None)
}

#[tauri::command]
pub(crate) async fn browser_overlay_place(
    webview: Webview,
    window_id: Option<Uuid>,
    placement: Placement,
) -> Result<(), String> {
    if !placement.valid() {
        return Err("market.invalid".into());
    }
    let _owner = owner(webview, window_id)?;
    #[cfg(any(windows, target_os = "macos"))]
    return platform::place(_owner, placement).await;
    #[cfg(not(any(windows, target_os = "macos")))]
    Ok(())
}

#[tauri::command]
pub(crate) async fn browser_overlay_focus(
    webview: Webview,
    window_id: Option<Uuid>,
) -> Result<(), String> {
    let _owner = owner(webview, window_id)?;
    #[cfg(any(windows, target_os = "macos"))]
    return platform::focus(_owner).await;
    #[cfg(not(any(windows, target_os = "macos")))]
    Ok(())
}

#[cfg(all(test, windows))]
#[tauri::command]
pub(crate) async fn fixture_size(webview: Webview, width: f64, height: f64) -> Result<(), String> {
    if !(600.0..=1920.0).contains(&width) || !(500.0..=1200.0).contains(&height) {
        return Err("invalid fixture size".into());
    }
    webview
        .window()
        .set_size(tauri::LogicalSize::new(width, height))
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_unbounded_native_regions_and_invalid_scale() {
        let mut placement = Placement {
            regions: vec![],
            scale: 1.0,
        };
        assert!(placement.valid());
        placement.scale = f64::NAN;
        assert!(!placement.valid());
        placement.scale = 1.0;
        placement.regions = vec![
            Region {
                x: 0.0,
                y: 0.0,
                width: 100.0,
                height: 100.0
            };
            129
        ];
        assert!(!placement.valid());
        placement.regions.truncate(1);
        placement.regions[0].x = -1.0;
        assert!(!placement.valid());
    }
}

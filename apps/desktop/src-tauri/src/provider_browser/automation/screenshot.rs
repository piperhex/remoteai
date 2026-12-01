use super::{Error, Result};
use serde_json::Value;

pub(super) const MAX_CAPTURE_BYTES: usize = 1_500_000;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BrowserImage {
    mime_type: &'static str,
    data: String,
}

pub(super) async fn capture(view: tauri::Webview) -> Result<Value> {
    Ok(serde_json::json!({"image": capture_image(view).await?}))
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
pub(in crate::provider_browser) async fn capture_image(_: tauri::Webview) -> Result<BrowserImage> {
    Err(Error::CaptureUnsupported)
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
pub(in crate::provider_browser) async fn capture_image(
    view: tauri::Webview,
) -> Result<BrowserImage> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let (mime_type, bytes) = super::webkit_snapshot::capture(view).await?;
    if bytes.is_empty() || bytes.len() > MAX_CAPTURE_BYTES {
        return Err(Error::Unavailable);
    }
    Ok(BrowserImage {
        mime_type,
        data: STANDARD.encode(bytes),
    })
}

#[cfg(windows)]
pub(in crate::provider_browser) async fn capture_image(
    view: tauri::Webview,
) -> Result<BrowserImage> {
    let response = super::devtools::capture(&view).await?;
    let data = response["data"]
        .as_str()
        .filter(|data| data.len() <= MAX_CAPTURE_BYTES.div_ceil(3) * 4)
        .ok_or(Error::Unavailable)?;
    Ok(BrowserImage {
        mime_type: "image/jpeg",
        data: data.to_owned(),
    })
}

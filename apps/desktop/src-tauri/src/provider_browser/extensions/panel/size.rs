use super::{Error, Result};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Deserialize, Serialize)]
pub(super) struct Size {
    pub width: u16,
    pub height: u16,
}

pub(super) const INITIAL: Size = Size {
    width: 320,
    height: 100,
};

#[cfg(windows)]
pub(super) async fn measure(view: &tauri::Webview) -> Result<Size> {
    let reply = crate::provider_browser::automation::devtools::call(
        view,
        "Runtime.evaluate",
        serde_json::json!({"expression":include_str!("measure.js"), "returnByValue":true}),
    )
    .await
    .map_err(|_| Error::Engine)?;
    let value = &reply["result"]["value"];
    if value.is_null() {
        // The first resize can precede layout in the newly created extension document.
        return Ok(INITIAL);
    }
    let size: Size = serde_json::from_value(value.clone()).map_err(|_| Error::Engine)?;
    Ok(Size {
        width: size.width.clamp(25, 800),
        height: size.height.clamp(25, 600),
    })
}

#[cfg(not(windows))]
pub(super) async fn measure(_: &tauri::Webview) -> Result<Size> {
    Err(Error::Unsupported)
}

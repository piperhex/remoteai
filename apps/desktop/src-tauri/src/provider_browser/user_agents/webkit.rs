use super::{BrowserError, Identity, Result};
use std::{sync::mpsc, time::Duration};
use tauri::Webview;

pub(super) fn apply(view: &Webview, identity: Identity) -> Result<()> {
    let agent = match identity {
        Identity::System => None,
        Identity::Custom { desktop, .. } => Some(desktop),
        Identity::Chrome => {
            let platform = if cfg!(target_os = "macos") {
                "Macintosh; Intel Mac OS X 10_15_7"
            } else {
                "X11; Linux x86_64"
            };
            Some(format!("Mozilla/5.0 ({platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36"))
        }
    };
    let (send, recv) = mpsc::sync_channel(1);
    view.with_webview(move |native| {
        #[cfg(target_os = "macos")]
        {
            unsafe extern "C" {
                fn set_browser_agent(view: *mut std::ffi::c_void, agent: *const std::ffi::c_char);
            }
            let value = agent.and_then(|s| std::ffi::CString::new(s).ok());
            // WebKit owns the WebView on this thread and copies the string during this call.
            unsafe {
                set_browser_agent(
                    native.inner(),
                    value.as_ref().map_or(std::ptr::null(), |s| s.as_ptr()),
                )
            };
        }
        #[cfg(target_os = "linux")]
        {
            use webkit2gtk::{SettingsExt, WebViewExt};
            let Some(settings) = native.inner().settings() else {
                return;
            };
            settings.set_user_agent(agent.as_deref());
        }
        let _ = send.send(());
    })
    .map_err(|_| BrowserError::Unavailable)?;
    recv.recv_timeout(Duration::from_secs(10))
        .map_err(|_| BrowserError::Unavailable)
}

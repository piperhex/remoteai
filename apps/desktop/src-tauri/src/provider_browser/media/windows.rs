use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_8;
use windows::core::Interface;

/// The controller also covers Web Audio, off-DOM players and frames that restart playback.
pub(super) fn mute(
    view: &tauri::webview::PlatformWebview,
    muted: bool,
) -> windows::core::Result<()> {
    // SAFETY: Called only inside with_webview on this WebView2's owning COM apartment.
    unsafe {
        view.controller()
            .CoreWebView2()?
            .cast::<ICoreWebView2_8>()?
            .SetIsMuted(muted)
    }
}

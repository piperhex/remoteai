//! Test-only send-stage counters and window control for the isolated RTC harness.
use super::{boundary, model::MAX_MESSAGE_BYTES, State};
use serde::Deserialize;

#[path = "send_metrics.rs"]
mod send_metrics;
pub(super) use send_metrics::{SendMetrics, SendSample};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Request {
    peer: String,
    channel: String,
    window: Option<Window>,
    reset: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Window {
    high: usize,
    low: usize,
}

#[tauri::command]
pub(super) async fn native_rtc_fixture_channel(
    window: tauri::Webview,
    state: tauri::State<'_, State>,
    request: Request,
) -> Result<SendSample, String> {
    super::authorize(&window)?;
    let peer = state
        .get(window.label(), &request.peer)
        .await
        .map_err(boundary)?;
    let channel = peer.channel(&request.channel).await.map_err(boundary)?;
    if let Some(window) = request.window {
        if !(MAX_MESSAGE_BYTES..=4 * 1024 * 1024).contains(&window.high)
            || window.low > window.high - MAX_MESSAGE_BYTES
        {
            return Err(boundary(super::Error::Invalid));
        }
        channel.test_watermarks(window.high, window.low).await;
    }
    Ok(channel.metrics.snapshot(request.reset))
}

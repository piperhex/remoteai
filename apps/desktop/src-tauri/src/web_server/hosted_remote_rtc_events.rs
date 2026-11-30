//! Hosted RTC events share the page's stream poll instead of consuming one HTTP socket per peer.
use super::super::hosted_streams::HostedStream;
use crate::native_rtc::{hosted, State};
use serde_json::Value;
use std::sync::Arc;

pub(super) fn start(state: State, identity: (String, String), stream: &Arc<HostedStream>) {
    let output = stream.channel::<Value>("rtc-events");
    let weak = Arc::downgrade(stream);
    tauri::async_runtime::spawn(async move {
        let (owner, id) = identity;
        while weak.strong_count() > 0 {
            let events = match hosted::poll(&state, &owner, &id).await {
                Ok(events) => events,
                Err(_) => break,
            };
            if events.as_array().is_some_and(Vec::is_empty) {
                continue;
            }
            let closed = events
                .as_array()
                .is_some_and(|batch| batch.iter().any(|event| event["kind"] == "closed"));
            // The stream enforces its existing frame/buffer bounds and closes on overflow.
            if output.send(events).is_err() || closed {
                break;
            }
        }
        if let Some(stream) = weak.upgrade() {
            stream.close("client.hostedStream.closed");
        }
    });
}

//! Explicit remote-viewer commands. Resource handles are resolved from the owning stream only.
use super::hosted_streams::HostedStream;
use serde_json::{json, Value};
use std::sync::Arc;
use tauri::{AppHandle, Manager};
#[path = "hosted_connectivity.rs"]
mod connectivity;
#[path = "hosted_remote_links.rs"]
mod links;
#[path = "hosted_remote_rtc_events.rs"]
mod rtc_events;

pub(super) fn supports_open(command: &str) -> bool {
    connectivity::supports_open(command)
        || matches!(
            command,
            "gui_remote_open" | "gui_remote_file_open" | "native_rtc_open" | "hosted_mapping_open"
        )
}

pub(super) fn supports_invoke(command: &str) -> bool {
    connectivity::supports_invoke(command)
        || matches!(
            command,
            "gui_remote_send"
                | "gui_remote_ack"
                | "gui_remote_bulk_send"
                | "native_rtc_operation"
                | "native_rtc_poll"
                | "native_rtc_receive"
                | "native_rtc_send"
                | "hosted_mapping_request"
                | "hosted_mapping_open_link"
        )
}

pub(super) async fn open(
    app: AppHandle,
    command: &str,
    args: Value,
    stream: &Arc<HostedStream>,
) -> Result<Value, String> {
    if connectivity::supports_open(command) {
        return connectivity::open(app, args, stream).await;
    }
    match command {
        "gui_remote_open" | "gui_remote_file_open" => open_relay(app, command, args, stream).await,
        "native_rtc_open" => open_rtc(app, args, stream).await,
        "hosted_mapping_open" => links::open(app, args, stream).await,
        _ => Err("INVALID_RECORD".into()),
    }
}

async fn open_relay(
    app: AppHandle,
    command: &str,
    args: Value,
    stream: &Arc<HostedStream>,
) -> Result<Value, String> {
    let id = uuid::Uuid::new_v4().to_string();
    stream.set_resource("remote", id.clone())?;
    let channels = (stream.channel("events"), stream.channel("bulk"));
    let result = if command == "gui_remote_open" {
        crate::remote_chat::hosted_open(app.clone(), args["request"].clone(), channels, id.clone())
            .await
    } else {
        crate::remote_chat::hosted_file_open(
            app.clone(),
            args["request"].clone(),
            channels,
            id.clone(),
        )
        .await
    };
    // Register even after a failed open; close is idempotent and catches a partially-created worker.
    stream.set_cleanup(Box::new(move || {
        tauri::async_runtime::spawn(async move {
            if let Err(error) = crate::remote_chat::hosted_close(app, id).await {
                eprintln!("Hosted remote cleanup failed: {error}");
            }
        });
    }));
    result.map(|()| Value::Null)
}

async fn open_rtc(
    app: AppHandle,
    args: Value,
    stream: &Arc<HostedStream>,
) -> Result<Value, String> {
    let owner = format!("hosted:{}", uuid::Uuid::new_v4());
    let state = app.state::<crate::native_rtc::State>().inner().clone();
    let store = (args["agentHub"].as_bool() == Some(true))
        .then(|| crate::remote_chat::p2p::Store::new(&app));
    let id = crate::native_rtc::hosted::open(&state, &owner, args["configuration"].clone(), store)
        .await?;
    let cleanup_owner = owner.clone();
    let cleanup_id = id.clone();
    let cleanup_state = state.clone();
    stream.set_cleanup(Box::new(move || {
        tauri::async_runtime::spawn(async move {
            if let Err(error) =
                crate::native_rtc::hosted::close(&cleanup_state, &cleanup_owner, &cleanup_id).await
            {
                eprintln!("Hosted RTC cleanup failed: {error}");
            }
        });
    }));
    stream.set_resource("rtc-owner", owner.clone())?;
    stream.set_resource("rtc", id.clone())?;
    if args["eventStream"].as_bool() == Some(true) {
        stream.set_resource("rtc-events", "stream".into())?;
        rtc_events::start(state, (owner, id.clone()), stream);
    }
    Ok(json!(id))
}

pub(super) async fn invoke(
    app: AppHandle,
    command: &str,
    args: Value,
    stream: &Arc<HostedStream>,
) -> Result<Value, String> {
    if connectivity::supports_invoke(command) {
        return connectivity::invoke(app, command, args, stream).await;
    }
    if command.starts_with("native_rtc_") {
        return rtc(app, command, args, stream).await;
    }
    if command == "hosted_mapping_request" {
        return links::invoke(app, args, stream).await;
    }
    if command == "hosted_mapping_open_link" {
        return links::open_link(app, args, stream).await;
    }
    let id = stream.resource_id("remote")?;
    match command {
        "gui_remote_send" | "gui_remote_ack" => {
            crate::remote_chat::hosted_request(app, id, command, args["request"].clone()).await?;
        }
        "gui_remote_bulk_send" => {
            let bytes = decode_bytes(&args["data"])?;
            crate::remote_chat::client_bulk_send::hosted_send(app, id, bytes).await?;
        }
        _ => return Err("INVALID_RECORD".into()),
    }
    Ok(Value::Null)
}

async fn rtc(
    app: AppHandle,
    command: &str,
    args: Value,
    stream: &Arc<HostedStream>,
) -> Result<Value, String> {
    use crate::native_rtc::hosted;
    let owner = stream.resource_id("rtc-owner")?;
    let id = stream.resource_id("rtc")?;
    let state = app.state::<crate::native_rtc::State>();
    match command {
        "native_rtc_operation" => {
            hosted::request(&state, &owner, &id, args["request"]["operation"].clone()).await
        }
        "native_rtc_poll" if stream.resource_id("rtc-events").is_err() => {
            hosted::poll(&state, &owner, &id).await
        }
        "native_rtc_receive" => {
            use base64::Engine;
            let bytes = hosted::receive(&state, &owner, &id).await?;
            Ok(json!(
                base64::engine::general_purpose::STANDARD.encode(bytes)
            ))
        }
        "native_rtc_send" => {
            let input = serde_json::from_value(args).map_err(|_| "INVALID_RECORD")?;
            hosted::send(&state, &owner, &id, input).await?;
            Ok(Value::Null)
        }
        _ => Err("INVALID_RECORD".into()),
    }
}

fn decode_bytes(value: &Value) -> Result<Vec<u8>, String> {
    use base64::Engine;
    let encoded = value
        .as_str()
        .filter(|text| text.len() <= 3 * 1024 * 1024)
        .ok_or("RESOURCE_LIMIT")?;
    base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .map_err(|_| "INVALID_RECORD".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explicit_viewer_allowlist_excludes_host_registration_and_native_capture() {
        assert!(supports_open("gui_remote_open"));
        assert!(supports_open("native_rtc_open"));
        assert!(supports_open("remote_native_path_open"));
        assert!(supports_invoke("remote_native_path_send"));
        assert!(!supports_open("remote_tcp_open"));
        assert!(!supports_invoke("remote_tcp_connect"));
        assert!(!supports_invoke("remote_chat_local_addresses"));
        assert!(!supports_open("remote_chat_attach"));
        assert!(!supports_invoke("remote_desktop_stream_open"));
        assert!(!supports_invoke("native_rtc_close"));
        assert!(!supports_invoke("shell_execute"));
    }

    #[test]
    fn binary_payload_is_bounded_and_validated() {
        assert_eq!(decode_bytes(&json!("AQID")).unwrap(), vec![1, 2, 3]);
        assert!(decode_bytes(&json!("!")).is_err());
        assert!(decode_bytes(&json!("a".repeat(3 * 1024 * 1024 + 1))).is_err());
    }
}

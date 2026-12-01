//! Authenticated hosted sessions reuse the relay worker without impersonating a native WebView.
use super::*;
use serde_json::Value;
use tauri::ipc::Response;

pub(crate) async fn hosted_open(
    app: AppHandle,
    input: Value,
    channels: (Channel<Batch>, Channel<Response>),
    client_id: String,
) -> Result<(), String> {
    let request = prepare_request(input, client_id)?;
    open_remote(app, request, channels.0, Some(channels.1)).await
}

fn prepare_request(mut input: Value, client_id: String) -> Result<OpenRequest, String> {
    input["clientId"] = Value::String(client_id);
    input["bulkEvents"] = Value::Null;
    // Cached older pages still use single-path RTC framing. New hosted pages explicitly opt in.
    let rtc_only = input["nativeTraversal"] != true;
    let mut request: OpenRequest = serde_json::from_value(input).map_err(|_| UNAVAILABLE)?;
    request.rtc_only = rtc_only;
    if !request.validate() {
        return Err(UNAVAILABLE.into());
    }
    Ok(request)
}

pub(crate) async fn hosted_file_open(
    app: AppHandle,
    input: Value,
    channels: (Channel<Batch>, Channel<Response>),
    client_id: String,
) -> Result<(), String> {
    // The JavaScript channel ID is a native-only field; hosted channels are supplied explicitly.
    let request = FileOpenRequest {
        client_id,
        session_id: input["sessionId"].as_str().ok_or(UNAVAILABLE)?.into(),
        ticket: input["ticket"].as_str().ok_or(UNAVAILABLE)?.into(),
        bulk_events: None,
    };
    for value in [&request.client_id, &request.session_id, &request.ticket] {
        uuid::Uuid::parse_str(value).map_err(|_| UNAVAILABLE)?;
    }
    open_file(app, request, channels.0, Some(channels.1)).await
}

pub(crate) async fn hosted_request(
    app: AppHandle,
    client_id: String,
    command: &str,
    input: Value,
) -> Result<(), String> {
    let action = match command {
        "gui_remote_send" => {
            let message: Outgoing =
                serde_json::from_value(input["message"].clone()).map_err(|_| UNAVAILABLE)?;
            message.validate().map_err(|_| UNAVAILABLE)?;
            ClientCommand::Send(message)
        }
        "gui_remote_ack" => {
            let sequence = input["sequence"].as_u64().ok_or(UNAVAILABLE)?;
            if input["bulk"].as_bool().unwrap_or(false) {
                ClientCommand::BulkAck(sequence)
            } else {
                ClientCommand::Ack(sequence)
            }
        }
        _ => return Err(UNAVAILABLE.into()),
    };
    submit(app, client_id, action).await
}

pub(crate) async fn hosted_close(app: AppHandle, client_id: String) -> Result<(), String> {
    let state = app.try_state::<ClientState>().ok_or(UNAVAILABLE)?;
    state.connections.lock().await.close(&client_id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hosted_capability_opt_in_preserves_cached_rtc_clients_and_server_owned_identity() {
        let id = uuid::Uuid::new_v4().to_string();
        let mut input = serde_json::json!({"clientId":"forged", "deviceId":"peer",
            "identity":{"userId":"owner", "baseUrl":"https://example.test"},
            "publicKey":"ab".repeat(32), "rtcOnly":false});
        let legacy = prepare_request(input.clone(), id.clone()).unwrap();
        assert!(legacy.rtc_only);
        assert_eq!(legacy.client_id, id);
        input["nativeTraversal"] = Value::Bool(true);
        let native = prepare_request(input, id).unwrap();
        assert!(!native.rtc_only);
        assert!(native.bulk_events.is_none());
    }
}

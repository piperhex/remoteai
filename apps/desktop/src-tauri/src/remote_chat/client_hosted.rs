//! Authenticated hosted sessions reuse the relay worker without impersonating a native WebView.
use super::*;
use serde_json::Value;
use tauri::ipc::Response;

pub(crate) async fn hosted_open(
    app: AppHandle,
    mut input: Value,
    channels: (Channel<Batch>, Channel<Response>),
    client_id: String,
) -> Result<(), String> {
    input["clientId"] = Value::String(client_id);
    input["bulkEvents"] = Value::Null;
    let mut request: OpenRequest = serde_json::from_value(input).map_err(|_| UNAVAILABLE)?;
    request.rtc_only = true;
    if !request.validate() {
        return Err(UNAVAILABLE.into());
    }
    open_remote(app, request, channels.0, Some(channels.1)).await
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

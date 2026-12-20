//! Read live Android access over the same authenticated, device-bound command channel.
//! The marker is handled as metadata by the app. It never starts a shell or requests privileges.
use super::{read, send, MaybeTlsStream, RemoteError, Result, TcpStream, WebSocket};
use crate::remote_command::messages;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::time::{Duration, Instant};

const STATUS: &str = ": remoteai-android-access-v1";
const BUDGET: Duration = Duration::from_secs(2);

/// A silent or failing phone must not block the other devices or make an unverified mode selectable.
pub(super) fn refresh(
    socket: &mut WebSocket<MaybeTlsStream<TcpStream>>,
    devices: &mut [Value],
    allowed: &impl Fn() -> bool,
) -> Result<()> {
    let mut pending = HashMap::new();
    let deadline = Instant::now() + BUDGET;
    for (index, device) in devices.iter_mut().enumerate() {
        if device["platform"] != "android" || device["available"] != true {
            continue;
        }
        device["available"] = Value::Bool(false);
        let id = uuid::Uuid::new_v4().to_string();
        send(
            socket,
            json!({"type":"remote-command", "requestId":id, "deviceId":device["deviceId"],
                "request":{"command":STATUS,"shell":"auto","timeoutSeconds":2}}),
        )?;
        pending.insert(id, index);
    }
    if pending.is_empty() {
        return Ok(());
    }
    while !pending.is_empty() && Instant::now() < deadline {
        let Some(message) = read(socket)? else {
            continue;
        };
        if message["type"] != "remote-command-result" {
            continue;
        }
        if let Some(index) = message["requestId"]
            .as_str()
            .and_then(|id| pending.remove(id))
        {
            apply(&mut devices[index], &message);
        }
    }
    if !allowed() {
        return Err(RemoteError::Cancelled);
    }
    Ok(())
}

fn apply(device: &mut Value, message: &Value) {
    let data = &message["data"];
    if message["error"]
        .as_str()
        .is_some_and(|error| !error.is_empty())
        || data["exitCode"] != 0
        || data["truncated"] == true
        || data["timedOut"] == true
    {
        return;
    }
    let Some(mode @ ("basic" | "adb" | "root")) = data["stdout"].as_str() else {
        return;
    };
    device["available"] = Value::Bool(true);
    device["androidAccess"] = Value::String(mode.into());
    if mode == "basic" {
        device["systemCommandHint"] = Value::String(messages::android_debugging_required().into());
    }
}

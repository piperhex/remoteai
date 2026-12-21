//! Child streams bind each EasyTier path to one authenticated outgoing chat session.
use crate::remote_chat::{grants, traversal};
use crate::web_server::hosted_streams::{attach_remote_child, HostedStream};
use serde_json::{json, Value};
use std::sync::Arc;
use tauri::{AppHandle, Manager};

const UNAVAILABLE: &str = "PATH_UNAVAILABLE";

pub(super) fn supports_open(command: &str) -> bool {
    command == "remote_native_path_open"
}

pub(super) fn supports_invoke(command: &str) -> bool {
    matches!(
        command,
        "remote_native_path_send"
            | "remote_native_bulk_send"
            | "remote_native_bulk_receive"
            | "remote_native_media"
    )
}

pub(super) async fn open(
    app: AppHandle,
    args: Value,
    stream: &Arc<HostedStream>,
) -> Result<Value, String> {
    let owner = attach_remote_child(&args, stream)?;
    let session = args["request"]["sessionId"]
        .as_str()
        .ok_or(UNAVAILABLE)?
        .to_owned();
    stream.set_resource("traversal-owner", owner.clone())?;
    stream.set_resource("traversal-session", session)?;
    let id = traversal::hosted::open(
        app.clone(),
        owner,
        args["request"].clone(),
        stream.channel("events"),
    )
    .await?;
    let cleanup_id = id.clone();
    stream.set_cleanup(Box::new(move || {
        tauri::async_runtime::spawn(async move {
            traversal::close(&app, &cleanup_id).await;
        });
    }));
    stream.set_resource("traversal", id.clone())?;
    Ok(json!(id))
}

pub(super) async fn invoke(
    app: AppHandle,
    command: &str,
    args: Value,
    stream: &Arc<HostedStream>,
) -> Result<Value, String> {
    let owner = stream.resource_id("traversal-owner")?;
    let session = stream.resource_id("traversal-session")?;
    let authority = app.state::<grants::State>().client_authority.clone();
    tauri::async_runtime::spawn_blocking(move || authority.require_owner(&session, &owner))
        .await
        .map_err(|_| UNAVAILABLE)?
        .map_err(|_| UNAVAILABLE)?;
    let id = stream.resource_id("traversal")?;
    traversal::hosted::request(&app, &id, command, args).await
}

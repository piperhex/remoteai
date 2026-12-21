//! Child streams bind every TCP/EasyTier resource to one authenticated outgoing chat session.
use crate::remote_chat::{tcp, traversal};
use crate::web_server::hosted_streams::{attach_remote_child, HostedStream};
use serde_json::{json, Value};
use std::sync::Arc;
use tauri::{AppHandle, Manager};

const UNAVAILABLE: &str = "PATH_UNAVAILABLE";

pub(super) fn supports_open(command: &str) -> bool {
    matches!(command, "remote_tcp_open" | "remote_native_path_open")
}

pub(super) fn supports_invoke(command: &str) -> bool {
    matches!(
        command,
        "remote_tcp_listen"
            | "remote_tcp_mappings"
            | "remote_tcp_unlisten"
            | "remote_tcp_connect"
            | "remote_tcp_socket"
            | "remote_chat_local_addresses"
            | "remote_native_path_send"
            | "remote_native_bulk_send"
            | "remote_native_bulk_receive"
            | "remote_native_media"
    )
}

pub(super) async fn open(
    app: AppHandle,
    command: &str,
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
    let native = command == "remote_native_path_open";
    let id = if native {
        traversal::hosted::open(
            app.clone(),
            owner,
            args["request"].clone(),
            stream.channel("events"),
        )
        .await?
    } else {
        tcp::hosted::open(
            &app,
            owner,
            args["request"].clone(),
            stream.channel("events"),
        )
        .await?
    };
    let cleanup_id = id.clone();
    stream.set_cleanup(Box::new(move || {
        tauri::async_runtime::spawn(async move {
            if native {
                traversal::close(&app, &cleanup_id).await;
            } else {
                app.state::<tcp::State>().stop(&cleanup_id).await;
            }
        });
    }));
    stream.set_resource(if native { "traversal" } else { "tcp" }, id.clone())?;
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
    let authority = app.state::<tcp::State>().client_authority.clone();
    tauri::async_runtime::spawn_blocking(move || authority.require_owner(&session, &owner))
        .await
        .map_err(|_| UNAVAILABLE)?
        .map_err(|_| UNAVAILABLE)?;
    if command.starts_with("remote_native_") {
        let id = stream.resource_id("traversal")?;
        traversal::hosted::request(&app, &id, command, args).await
    } else {
        tcp::hosted::request(&app, stream.resource_id("tcp")?, command, args).await
    }
}

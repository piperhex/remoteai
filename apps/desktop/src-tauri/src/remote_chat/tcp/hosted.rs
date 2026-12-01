//! Hosted TCP calls reuse native socket services after the parent relay's ownership check.
use super::{commands, service::Event, State};
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{ipc::Channel, AppHandle, Manager};

const UNAVAILABLE: &str = "PATH_UNAVAILABLE";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Open {
    session_id: String,
    generation: u64,
}

pub(crate) async fn open(
    app: &AppHandle,
    owner: String,
    input: Value,
    events: Channel<Event>,
) -> Result<String, String> {
    let request: Open = serde_json::from_value(input).map_err(|_| UNAVAILABLE)?;
    app.state::<State>()
        .open_owned(request.session_id, request.generation, events, Some(owner))
        .await
        .map_err(|_| UNAVAILABLE.into())
}

pub(crate) async fn request(
    app: &AppHandle,
    id: String,
    command: &str,
    args: Value,
) -> Result<Value, String> {
    // The caller's groupId is ignored; the authenticated child stream selects the group.
    let mut input = args.get("request").cloned().unwrap_or_else(|| json!({}));
    input
        .as_object_mut()
        .ok_or(UNAVAILABLE)?
        .insert("groupId".into(), json!(id));
    let result = match command {
        "remote_tcp_listen" => commands::listen(app, parse(input)?)
            .await
            .map(|port| json!(port)),
        "remote_tcp_unlisten" => commands::unlisten(app, parse(input)?)
            .await
            .map(|()| Value::Null),
        "remote_tcp_connect" => commands::connect(app, parse(input)?)
            .await
            .map(|id| json!(id)),
        "remote_tcp_socket" => commands::socket(app, parse(input)?)
            .await
            .map(|()| Value::Null),
        "remote_chat_local_addresses" => {
            app.state::<State>()
                .group(&id)
                .await
                .map_err(|_| UNAVAILABLE)?;
            tauri::async_runtime::spawn_blocking(csw_chat_connectivity::local_addresses)
                .await
                .map_err(|_| UNAVAILABLE)?
                .map(|addresses| json!(addresses))
                .map_err(|_| UNAVAILABLE.to_owned())
        }
        _ => Err(UNAVAILABLE.into()),
    };
    result.map_err(|_| UNAVAILABLE.into())
}

fn parse<T: serde::de::DeserializeOwned>(value: Value) -> Result<T, String> {
    serde_json::from_value(value).map_err(|_| UNAVAILABLE.into())
}

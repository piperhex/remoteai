//! The hosting client's engine provides the same traversal, bulk and media paths to leased web views.
use base64::{engine::general_purpose::STANDARD, Engine as _};
use csw_chat_connectivity::Event;
use serde_json::{json, Value};
use tauri::{ipc::Channel, AppHandle};

const UNAVAILABLE: &str = "PATH_UNAVAILABLE";
const MAX_ENCODED_BYTES: usize = 3 * 1024 * 1024;

pub(crate) async fn open(
    app: AppHandle,
    owner: String,
    input: Value,
    events: Channel<Event>,
) -> Result<String, String> {
    super::open(app, parse(input)?, events, Some(owner))
        .await
        .map_err(|_| UNAVAILABLE.into())
}

pub(crate) async fn request(
    app: &AppHandle,
    id: &str,
    command: &str,
    args: Value,
) -> Result<Value, String> {
    let mut input = args.get("request").cloned().unwrap_or_else(|| json!({}));
    input
        .as_object_mut()
        .ok_or(UNAVAILABLE)?
        .insert("id".into(), json!(id));
    let result = match command {
        "remote_native_path_send" => super::send(app, parse(input)?).await.map(|()| Value::Null),
        "remote_native_media" => super::media(app, parse(input)?).await,
        "remote_native_bulk_receive" => super::bulk::receive(app, id)
            .await
            .map(|bytes| json!(STANDARD.encode(bytes))),
        "remote_native_bulk_send" => {
            let encoded = args["data"]
                .as_str()
                .filter(|data| data.len() <= MAX_ENCODED_BYTES)
                .ok_or(UNAVAILABLE)?;
            let bytes = STANDARD.decode(encoded).map_err(|_| UNAVAILABLE)?;
            let generation = args["generation"].as_u64().ok_or(UNAVAILABLE)?;
            super::send_bulk(app, id, generation, &bytes)
                .await
                .map(|()| Value::Null)
        }
        _ => Err(UNAVAILABLE.into()),
    };
    result.map_err(|_| UNAVAILABLE.into())
}

fn parse<T: serde::de::DeserializeOwned>(value: Value) -> Result<T, String> {
    serde_json::from_value(value).map_err(|_| UNAVAILABLE.into())
}

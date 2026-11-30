//! Hosted peers have an unguessable owner separate from every native window.
use super::{boundary, model::Configuration, State};
use serde::Deserialize;
use serde_json::Value;

pub(crate) async fn open(
    state: &State,
    owner: &str,
    configuration: Value,
) -> Result<String, String> {
    let config: Configuration =
        serde_json::from_value(configuration).map_err(|_| "INVALID_RECORD")?;
    state.open(owner, config).await.map_err(boundary)
}

pub(crate) async fn request(
    state: &State,
    owner: &str,
    id: &str,
    input: Value,
) -> Result<Value, String> {
    let operation = serde_json::from_value(input).map_err(|_| "INVALID_RECORD")?;
    state
        .get(owner, id)
        .await
        .map_err(boundary)?
        .operate(operation)
        .await
        .map_err(boundary)
}

pub(crate) async fn poll(state: &State, owner: &str, id: &str) -> Result<Value, String> {
    let events = state
        .get(owner, id)
        .await
        .map_err(boundary)?
        .poll()
        .await
        .map_err(boundary)?;
    serde_json::to_value(events).map_err(|_| "INVALID_RECORD".into())
}

pub(crate) async fn receive(state: &State, owner: &str, id: &str) -> Result<Vec<u8>, String> {
    state
        .get(owner, id)
        .await
        .map_err(boundary)?
        .receive_binary()
        .await
        .map_err(boundary)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Send {
    key: String,
    text: bool,
    data: Vec<u8>,
}

pub(crate) async fn send(state: &State, owner: &str, id: &str, input: Send) -> Result<(), String> {
    if input.data.len() > super::model::MAX_MESSAGE_BYTES {
        return Err("RESOURCE_LIMIT".into());
    }
    let peer = state.get(owner, id).await.map_err(boundary)?;
    peer.channel(&input.key)
        .await
        .map_err(boundary)?
        .send(input.data.into(), input.text)
        .await
        .map_err(boundary)
}

pub(crate) async fn close(state: &State, owner: &str, id: &str) -> Result<(), String> {
    state.close(owner, id).await.map_err(boundary)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[tokio::test]
    async fn hosted_peer_is_isolated_from_other_streams_and_native_windows() {
        let state = State::default();
        let id = open(
            &state,
            "hosted:owner",
            json!({"iceServers":[], "relayOnly":false, "receiveMedia":false}),
        )
        .await
        .unwrap();
        for stranger in ["main", "hosted:other"] {
            assert!(request(&state, stranger, &id, json!({"kind":"stats"}))
                .await
                .is_err());
            assert!(close(&state, stranger, &id).await.is_err());
        }
        assert!(state.get("hosted:owner", &id).await.is_ok());
        close(&state, "hosted:owner", &id).await.unwrap();
        assert!(state.get("hosted:owner", &id).await.is_err());
    }
}

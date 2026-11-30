use crate::gui_terminal::links::{hosted_listener, LinkReply, LinkRequest, LinkState};
use crate::web_server::hosted_streams::HostedStream;
use serde_json::Value;
use std::sync::Arc;
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;

pub(super) async fn open(
    app: AppHandle,
    args: Value,
    stream: &Arc<HostedStream>,
) -> Result<Value, String> {
    let input = &args["request"];
    if !matches!(input["type"].as_str(), Some("listen" | "udpListen")) {
        return Err("INVALID_RECORD".into());
    }
    let request = serde_json::from_value(input.clone()).map_err(|_| "INVALID_RECORD")?;
    let state = app.state::<Arc<LinkState>>().inner().clone();
    let reply = hosted_listener(&state, request).await?;
    let LinkReply::Listener { ref id, port } = reply else {
        return Err("INVALID_RECORD".into());
    };
    let id = id.clone();
    let cleanup_id = id.clone();
    stream.set_cleanup(Box::new(move || {
        tauri::async_runtime::spawn(async move {
            if let Err(error) =
                hosted_listener(&state, LinkRequest::Stop { scope: cleanup_id }).await
            {
                eprintln!("Hosted mapping cleanup failed: {error}");
            }
        });
    }));
    stream.set_resource("link", id)?;
    stream.set_resource("link-port", port.to_string())?;
    stream.set_resource(
        "link-kind",
        if input["type"] == "listen" {
            "tcp"
        } else {
            "udp"
        }
        .into(),
    )?;
    serde_json::to_value(reply).map_err(|_| "INVALID_RECORD".into())
}

pub(super) async fn open_link(
    app: AppHandle,
    args: Value,
    stream: &HostedStream,
) -> Result<Value, String> {
    stream.resource_id("link")?;
    if stream.resource_id("link-kind")? != "tcp" {
        return Err("INVALID_RECORD".into());
    }
    let port = stream
        .resource_id("link-port")?
        .parse()
        .map_err(|_| "INVALID_RECORD")?;
    let value = args["url"].as_str().ok_or("INVALID_RECORD")?;
    validate_url(value, port)?;
    let value = value.to_owned();
    tauri::async_runtime::spawn_blocking(move || app.opener().open_url(value, None::<&str>))
        .await
        .map_err(|_| "PATH_UNAVAILABLE")?
        .map_err(|_| "client.conversation.couldNotOpenTheLinkPleaseTryAgainShortly")?;
    Ok(Value::Null)
}

fn validate_url(value: &str, port: u16) -> Result<(), String> {
    let parsed = url::Url::parse(value).map_err(|_| "INVALID_RECORD")?;
    if value.len() > 8192
        || !matches!(parsed.scheme(), "http" | "https")
        || parsed.host_str() != Some("127.0.0.1")
        || parsed.port_or_known_default() != Some(port)
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return Err("INVALID_RECORD".into());
    }
    Ok(())
}

pub(super) async fn invoke(
    app: AppHandle,
    args: Value,
    stream: &Arc<HostedStream>,
) -> Result<Value, String> {
    let mut input = args["request"].clone();
    validate_action(&input)?;
    // Ignore caller-provided scope; a stream can only access its own listener and accepted sockets.
    input["scope"] = Value::String(stream.resource_id("link")?);
    let request = serde_json::from_value(input).map_err(|_| "INVALID_RECORD")?;
    let reply = hosted_listener(app.state::<Arc<LinkState>>().inner(), request).await?;
    serde_json::to_value(reply).map_err(|_| "INVALID_RECORD".into())
}

fn validate_action(input: &Value) -> Result<(), String> {
    if matches!(
        input["type"].as_str(),
        Some("accept" | "read" | "write" | "close" | "udpRead" | "udpWrite")
    ) {
        Ok(())
    } else {
        Err("INVALID_RECORD".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn listener_cannot_connect_arbitrary_destinations_or_create_more_listeners() {
        for kind in ["connect", "udpConnect", "listen", "udpListen", "stop"] {
            assert!(validate_action(&json!({"type":kind})).is_err());
        }
        for kind in ["accept", "read", "write", "close", "udpRead", "udpWrite"] {
            assert!(validate_action(&json!({"type":kind})).is_ok());
        }
    }

    #[test]
    fn browser_open_is_bound_to_the_client_listener_port() {
        assert!(validate_url("http://127.0.0.1:9000/test?q=1", 9000).is_ok());
        for value in [
            "http://127.0.0.1:9001",
            "https://remote.test:9000",
            "file:///tmp/test",
            "http://user@127.0.0.1:9000",
            "http://127.0.0.1:9000@remote.test",
        ] {
            assert!(validate_url(value, 9000).is_err());
        }
    }
}

//! Explicit terminal/SSH allowlist. Session ids supplied by the browser must match its channel.
use super::{argument, block_on, hosted_streams::HostedStream, serialize};
use csw_ssh_client::Client;
use serde_json::{json, Value};
use std::sync::Arc;
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;

const TERMINAL: &str = "terminal";
const SSH: &str = "ssh";
const SSH_TOOLS: &str = "ssh-tools";
const CLOSED: &str = "client.ssh.closed";

pub(super) fn supports_open(command: &str) -> bool {
    matches!(
        command,
        "codex_gui_terminal_open"
            | "codex_gui_ssh_open"
            | "hosted_ssh_tools_open"
            | "hosted_ssh_monitor_open"
    )
}

pub(super) fn supports_invoke(command: &str) -> bool {
    matches!(
        command,
        "codex_gui_terminal_command"
            | "codex_gui_ssh_command"
            | "codex_gui_ssh_files"
            | "codex_gui_ssh_monitor"
            | "codex_gui_ssh_probe"
            | "codex_gui_ssh_ensure_x11"
            | "hosted_terminal_open_link"
    )
}

pub(super) fn open(
    app: AppHandle,
    command: &str,
    args: Value,
    stream: &Arc<HostedStream>,
) -> Result<Value, String> {
    match command {
        "codex_gui_terminal_open" => {
            let result = crate::gui_terminal::hosted::open(
                &app,
                argument(&args, "request")?,
                stream.channel("onEvent"),
            )?;
            let id: String = argument(&result, "id")?;
            let closing = id.clone();
            stream.set_cleanup(Box::new(move || {
                crate::gui_terminal::hosted::close(&app, closing)
            }));
            stream.set_resource(TERMINAL, id)?;
            Ok(result)
        }
        "codex_gui_ssh_open" => open_ssh(app, args, stream),
        "hosted_ssh_monitor_open" => {
            // The authenticated parent owns the SSH id. Never accept it from a browser payload.
            let id = super::hosted_streams::attach_ssh_monitor(&args, stream)?;
            let client = app.state::<Arc<Client>>().inner().clone();
            let channel = stream.channel("onSample");
            let weak = Arc::downgrade(stream);
            let worker = tauri::async_runtime::spawn(async move {
                loop {
                    match client.monitor(&id).await {
                        Ok(value) => {
                            if channel.send(value).is_err() {
                                break;
                            }
                        }
                        Err(_) => {
                            if let Some(stream) = weak.upgrade() {
                                stream.close(CLOSED);
                            }
                            break;
                        }
                    }
                    tokio::time::sleep(std::time::Duration::from_secs(1)).await;
                }
            });
            stream.set_cleanup(Box::new(move || worker.abort()));
            Ok(Value::Null)
        }
        "hosted_ssh_tools_open" => {
            stream.set_resource(SSH_TOOLS, String::new())?;
            Ok(Value::Null)
        }
        _ => Err(CLOSED.to_owned()),
    }
}

fn open_ssh(app: AppHandle, args: Value, stream: &Arc<HostedStream>) -> Result<Value, String> {
    let client = app.state::<Arc<Client>>().inner().clone();
    let channel = stream.channel("onEvent");
    let result = block_on(async {
        client
            .open(
                argument(&args, "request")?,
                Arc::new(move |event| channel.send(event).is_ok()),
            )
            .await
            .map_err(|error| error.to_string())
    })?;
    let id = result.id.clone();
    let closing = id.clone();
    stream.set_cleanup(Box::new(move || {
        let request = csw_ssh_client::Command::Close { id: closing };
        if let Err(error) = tauri::async_runtime::block_on(client.command(request)) {
            eprintln!("hosted SSH cleanup failed: {error}");
        }
    }));
    stream.set_resource(SSH, id)?;
    serialize(Ok(result))
}

pub(super) fn invoke(
    app: AppHandle,
    command: &str,
    args: Value,
    stream: &Arc<HostedStream>,
) -> Result<Value, String> {
    match command {
        "hosted_terminal_open_link" => open_link(app, args, stream),
        "codex_gui_terminal_command" => {
            let request = owned_request(stream, TERMINAL, &args)?;
            if request.get("type").and_then(Value::as_str) == Some("close") {
                stream.close(CLOSED);
                return Ok(Value::Null);
            }
            crate::gui_terminal::hosted::command(&app, request)
        }
        "codex_gui_ssh_command" => ssh_command(app, args, stream),
        "codex_gui_ssh_files" => {
            let id = owned_id(stream, SSH, &args)?;
            let client = app.state::<Arc<Client>>();
            serialize(block_on(async {
                client
                    .files(&id, argument(&args, "request")?)
                    .await
                    .map_err(|error| error.to_string())
            }))
        }
        "codex_gui_ssh_monitor" => {
            let id = owned_id(stream, SSH, &args)?;
            let client = app.state::<Arc<Client>>();
            serialize(block_on(async {
                client.monitor(&id).await.map_err(|error| error.to_string())
            }))
        }
        "codex_gui_ssh_probe" | "codex_gui_ssh_ensure_x11" => tools(command, args, stream),
        _ => Err(CLOSED.to_owned()),
    }
}

fn open_link(app: AppHandle, args: Value, stream: &HostedStream) -> Result<Value, String> {
    owned_id(stream, TERMINAL, &args).or_else(|_| owned_id(stream, SSH, &args))?;
    let url: String = argument(&args, "url")?;
    validate_link(&url)?;
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|_| "client.conversation.couldNotOpenTheLinkPleaseTryAgainShortly".to_owned())?;
    Ok(Value::Null)
}

fn validate_link(value: &str) -> Result<(), String> {
    const MAX_LINK_BYTES: usize = 8192;
    let url = url::Url::parse(value).ok();
    if value.len() > MAX_LINK_BYTES
        || !url.is_some_and(|url| {
            matches!(url.scheme(), "http" | "https")
                && url.host_str().is_some()
                && url.username().is_empty()
                && url.password().is_none()
        })
    {
        return Err("client.terminal.checkTheLinkAndTryAgain".to_owned());
    }
    Ok(())
}

fn ssh_command(app: AppHandle, args: Value, stream: &Arc<HostedStream>) -> Result<Value, String> {
    let request = owned_request(stream, SSH, &args)?;
    if request.get("type").and_then(Value::as_str) == Some("close") {
        stream.close(CLOSED);
        return Ok(Value::Null);
    }
    let client = app.state::<Arc<Client>>();
    let request = serde_json::from_value(request).map_err(|_| CLOSED.to_owned())?;
    serialize(block_on(async {
        client
            .command(request)
            .await
            .map_err(|error| error.to_string())
    }))
}

fn tools(command: &str, args: Value, stream: &Arc<HostedStream>) -> Result<Value, String> {
    stream.resource_id(SSH_TOOLS)?;
    if command == "codex_gui_ssh_probe" {
        serialize(block_on(async {
            csw_ssh_client::probe(argument(&args, "endpoint")?)
                .await
                .map_err(|error| error.to_string())
        }))
    } else {
        block_on(async {
            csw_ssh_client::ensure_x11(argument(&args, "options")?)
                .await
                .map_err(|error| error.to_string())
        })?;
        Ok(json!(null))
    }
}

fn owned_request(stream: &HostedStream, kind: &str, args: &Value) -> Result<Value, String> {
    let request = args.get("request").ok_or_else(|| CLOSED.to_owned())?;
    owned_id(stream, kind, request)?;
    Ok(request.clone())
}

fn owned_id(stream: &HostedStream, kind: &str, args: &Value) -> Result<String, String> {
    let id = stream.resource_id(kind)?;
    if args.get("id").and_then(Value::as_str) != Some(&id) {
        return Err(CLOSED.to_owned());
    }
    Ok(id)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn commands_are_explicitly_scoped() {
        assert!(supports_open("codex_gui_ssh_open"));
        assert!(supports_invoke("codex_gui_ssh_files"));
        assert!(!supports_invoke("codex_gui_request"));
        assert!(!supports_open("codex_gui_terminal_command"));
    }
    #[test]
    fn links_only_allow_web_urls_without_embedded_credentials() {
        assert!(validate_link("http://127.0.0.1:3000/path").is_ok());
        assert!(validate_link("https://example.test/").is_ok());
        for url in [
            "file:///c:/windows",
            "javascript:alert(1)",
            "https://user:secret@example.test/",
        ] {
            assert!(validate_link(url).is_err());
        }
    }
}

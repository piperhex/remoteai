use super::super::protocol::{CommandRequest, ExecuteRequest, Shell};
use super::*;
use std::{net::TcpListener, thread};

const TARGET: &str = "df73d734-9cda-43ba-9e27-9d496af3fd05";

fn connected(
    server: impl FnOnce(WebSocket<TcpStream>) + Send + 'static,
) -> (WebSocket<MaybeTlsStream<TcpStream>>, thread::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let worker = thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        server(tungstenite::accept(stream).unwrap());
    });
    let stream = TcpStream::connect(address).unwrap();
    let (mut client, _) =
        tungstenite::client(format!("ws://{address}"), MaybeTlsStream::Plain(stream)).unwrap();
    set_timeout(&mut client).unwrap();
    (client, worker)
}

fn requester(desktop_only: bool) -> Requester<'static> {
    Requester {
        current_device: "current",
        desktop_only,
    }
}

fn snapshot(online: bool, capabilities: Value) -> Value {
    json!({"type":"devices-snapshot", "devices":[
        {"deviceId":"current", "name":"Here", "online":true},
        {"deviceId":TARGET, "name":"Office", "platform":"windows", "online":online,
            "capabilities":capabilities, "activeAccountId":"must-not-leak"}
    ]})
}

/// Route one Agent Hub action through a real Remote Command requester socket to the test host.
pub(in crate::remote_command) fn agent_exchange(
    ticket: uuid::Uuid,
    host: impl FnOnce(CommandRequest) -> Value + Send + 'static,
) {
    let call: super::super::agent_hub::RunRequest = serde_json::from_value(json!({
        "identity":{"baseUrl":"https://cloud.test","userId":"test-owner"},
        "deviceId":TARGET, "ticket":ticket
    }))
    .unwrap();
    let (mut socket, server) = connected(move |mut socket| {
        socket
            .send(Message::Text(
                snapshot(true, json!(["remote-command"])).to_string().into(),
            ))
            .unwrap();
        let frame: Value = serde_json::from_str(socket.read().unwrap().to_text().unwrap()).unwrap();
        assert_eq!(frame["type"], "remote-command");
        assert_eq!(frame["deviceId"], TARGET);
        assert_eq!(
            frame["request"]["command"],
            format!("# remoteai-agent-hub-v1 run {ticket}")
        );
        assert!(!frame.to_string().contains("test-owner"));
        let mut response = host(serde_json::from_value(frame["request"].clone()).unwrap());
        response["requestId"] = frame["requestId"].clone();
        socket
            .send(Message::Text(response.to_string().into()))
            .unwrap();
    });
    let receipt = receive(&mut socket, requester(true), call.command(), || true).unwrap();
    call.check_receipt(&receipt).unwrap();
    server.join().unwrap();
}

fn execution() -> ToolRequest {
    ToolRequest::Execute {
        request: ExecuteRequest {
            device_id: TARGET.into(),
            command: CommandRequest {
                command: "whoami".into(),
                cwd: None,
                shell: Shell::Auto,
                timeout_seconds: 30,
            },
        },
    }
}

#[test]
fn directory_excludes_current_pc_and_private_account_fields() {
    let (mut socket, server) = connected(|mut socket| {
        socket
            .send(Message::Text(
                snapshot(true, json!(["remote-command"])).to_string().into(),
            ))
            .unwrap();
    });
    let result = receive(&mut socket, requester(false), ToolRequest::List, || true).unwrap();
    assert_eq!(result["computers"].as_array().unwrap().len(), 1);
    assert_eq!(result["computers"][0]["available"], true);
    assert!(!result.to_string().contains("must-not-leak"));
    server.join().unwrap();
}

#[test]
fn android_queries_live_access_without_exposing_the_reply_or_touching_pcs() {
    let (mut socket, server) = connected(|mut socket| {
        let mut directory = snapshot(true, json!(["remote-command"]));
        let devices = directory["devices"].as_array_mut().unwrap();
        for mode in ["basic", "adb", "root", "invalid", "offline"] {
            devices.push(
                json!({"deviceId":mode, "platform":"android", "name":"Phone",
                "online":mode != "offline", "capabilities":["remote-command"]}),
            );
        }
        socket
            .send(Message::Text(directory.to_string().into()))
            .unwrap();
        let requests: Vec<Value> = (0..4)
            .map(|_| {
                let request: Value =
                    serde_json::from_str(socket.read().unwrap().to_text().unwrap()).unwrap();
                assert_eq!(
                    request["request"]["command"],
                    ": remoteai-android-access-v1"
                );
                assert_ne!(request["deviceId"], TARGET);
                assert_ne!(request["deviceId"], "offline");
                request
            })
            .collect();
        for request in requests.into_iter().rev() {
            let mode = if request["deviceId"] == "invalid" {
                json!("private-data")
            } else {
                request["deviceId"].clone()
            };
            socket
                .send(Message::Text(
                    json!({"type":"remote-command-result",
                "requestId":request["requestId"], "data":{"stdout":mode,"exitCode":0}})
                    .to_string()
                    .into(),
                ))
                .unwrap();
        }
    });
    let result = receive(&mut socket, requester(false), ToolRequest::List, || true).unwrap();
    let devices = &result["computers"];
    assert_eq!(devices[0]["platform"], "windows");
    assert!(devices[0].get("androidAccess").is_none());
    for (index, mode) in [(1, "basic"), (2, "adb"), (3, "root")] {
        assert_eq!(devices[index]["androidAccess"], mode);
        assert_eq!(devices[index]["available"], true);
    }
    assert!(devices[1]["systemCommandHint"].is_string());
    assert_eq!(devices[4]["available"], false);
    assert_eq!(devices[5]["online"], false);
    assert!(!result.to_string().contains("private-data"));
    server.join().unwrap();
}

#[test]
fn unresponsive_android_does_not_hide_available_computers() {
    let (mut socket, server) = connected(|mut socket| {
        let mut directory = snapshot(true, json!(["remote-command"]));
        directory["devices"].as_array_mut().unwrap().push(json!({
            "deviceId":"silent", "platform":"android", "name":"Phone",
            "online":true, "capabilities":["remote-command"]
        }));
        socket
            .send(Message::Text(directory.to_string().into()))
            .unwrap();
        let request: Value =
            serde_json::from_str(socket.read().unwrap().to_text().unwrap()).unwrap();
        assert_eq!(request["deviceId"], "silent");
        // A late or unrelated reply cannot make this phone selectable.
        socket
            .send(Message::Text(
                json!({"type":"remote-command-result","requestId":"other",
            "data":{"stdout":"root","exitCode":0}})
                .to_string()
                .into(),
            ))
            .unwrap();
        assert!(socket.read().is_err());
    });
    let result = receive(&mut socket, requester(false), ToolRequest::List, || true).unwrap();
    assert_eq!(result["computers"][0]["available"], true);
    let phone = &result["computers"][1];
    assert_eq!(phone["online"], true);
    assert_eq!(phone["available"], false);
    assert!(phone.get("androidAccess").is_none());
    drop(socket);
    server.join().unwrap();
}

#[test]
fn sends_exact_target_and_correlates_result_despite_other_events() {
    let (mut socket, server) = connected(|mut socket| {
        socket
            .send(Message::Text(
                snapshot(true, json!(["remote-command"])).to_string().into(),
            ))
            .unwrap();
        let request: Value =
            serde_json::from_str(socket.read().unwrap().to_text().unwrap()).unwrap();
        assert_eq!(request["deviceId"], TARGET);
        assert_eq!(request["request"]["command"], "whoami");
        socket
            .send(Message::Text(
                json!({"type":"remote-command-result", "requestId":"unrelated"})
                    .to_string()
                    .into(),
            ))
            .unwrap();
        socket
            .send(Message::Text(
                json!({"type":"remote-command-result", "requestId":request["requestId"],
            "data":{"stdout":"office-user", "exitCode":0}, "error":""})
                .to_string()
                .into(),
            ))
            .unwrap();
    });
    let result = receive(&mut socket, requester(false), execution(), || true).unwrap();
    assert_eq!(result["deviceId"], TARGET);
    assert_eq!(result["data"]["stdout"], "office-user");
    server.join().unwrap();
}

#[test]
fn project_commands_recheck_the_desktop_and_authorization_before_dispatch() {
    for (platform, revoked) in [
        (json!("Android"), false),
        (Value::Null, false),
        (json!(" "), false),
        (json!("windows"), true),
    ] {
        let (mut socket, server) = connected(move |mut socket| {
            let mut directory = snapshot(true, json!(["remote-command"]));
            directory["devices"][1]["platform"] = platform;
            socket
                .send(Message::Text(directory.to_string().into()))
                .unwrap();
            assert!(socket.read().is_err());
        });
        let checked = std::cell::Cell::new(false);
        let result = receive(&mut socket, requester(true), execution(), || {
            !revoked || !checked.replace(true)
        });
        if revoked {
            assert!(matches!(result, Err(RemoteError::Cancelled)));
        } else {
            assert!(matches!(result, Err(RemoteError::Denied)));
        }
        drop(socket);
        server.join().unwrap();
    }
}

#[test]
fn offline_or_uninstalled_targets_never_receive_a_command() {
    for (online, capabilities) in [(false, json!(["remote-command"])), (true, json!([]))] {
        let (mut socket, server) = connected(move |mut socket| {
            socket
                .send(Message::Text(
                    snapshot(online, capabilities).to_string().into(),
                ))
                .unwrap();
            assert!(socket.read().is_err());
        });
        assert!(receive(&mut socket, requester(false), execution(), || true).is_err());
        drop(socket);
        server.join().unwrap();
    }
}

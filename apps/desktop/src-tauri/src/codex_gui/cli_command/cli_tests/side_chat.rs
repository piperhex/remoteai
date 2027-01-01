//! Verify real Codex history isolation while the main turn is waiting on the model.
use super::{fixture, model_catalog, write_config, Client, TIMEOUT};
use crate::codex_gui::{protocol::AccessMode, side_chat};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::path::Path;
use tokio::time::{sleep, timeout, Duration};

const MODEL: &str = "gui-proxy-fixture";
const VISION_MODEL: &str = "side-vision-fixture";

fn legacy(local_tools: bool) -> side_chat::Tools {
    side_chat::Tools {
        local_tools,
        access: None,
    }
}

async fn start(client: &mut Client, thread: &str, text: &str) -> String {
    let params = side_chat::turn_params(side_chat::Prompt {
        side_id: thread.into(),
        text: text.into(),
        model: Some(MODEL.into()),
        ..Default::default()
    })
    .unwrap();
    let result = client.rpc("turn/start", params).await;
    result["turn"]["id"].as_str().unwrap().to_owned()
}

async fn ask(client: &mut Client, thread: &str, text: &str) {
    let turn = start(client, thread, text).await;
    client.completed(&turn).await;
}

async fn wait_for_request(server: &fixture::Server, count: usize) {
    timeout(TIMEOUT, async {
        // The URL arrives before the server finishes reading and storing the request body.
        while server.response_count() < count || !server.has_held_response() {
            sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
}

async fn resume(client: &mut Client, id: &str, parent: &str, tools: side_chat::Tools) {
    // The host rechecks the on-disk relationship on every send, including the very first one.
    let meta = client
        .rpc("thread/read", json!({"threadId":id,"includeTurns":false}))
        .await;
    assert_eq!(meta["thread"]["id"], id);
    assert!(side_chat::belongs_to(&meta["thread"], parent));
    let mut params = side_chat::thread_params(id, Some(MODEL), tools);
    let config = client
        .rpc("config/read", json!({"includeLayers": false}))
        .await;
    side_chat::disable_servers(&mut params, &config).unwrap();
    let response = client.rpc("thread/resume", params).await;
    assert!(side_chat::belongs_to(&response["thread"], parent));
    assert_ne!(response["thread"]["status"]["type"], "active");
}

#[tokio::test]
#[ignore = "Set CODEX_GUI_TEST_CLI to a Codex binary with attached threads; loopback fixture only"]
async fn real_cli_side_chat_inherits_active_parent_without_writing_back() {
    let executable = std::env::var_os("CODEX_GUI_TEST_CLI").unwrap();
    let executable = Path::new(&executable);
    let server = fixture::Server::local(model_catalog(executable).await);
    let home = tempfile::tempdir().unwrap();
    write_config(home.path(), &server.url);
    let mut client = Client::start(executable, home.path()).await;
    let started = client
        .rpc(
            "thread/start",
            json!({"cwd":home.path(),"model":MODEL,
        "sandbox":"read-only","approvalPolicy":"never"}),
        )
        .await;
    let parent = started["thread"]["id"].as_str().unwrap();
    ask(&mut client, parent, "main-first").await;
    server.hold_next();
    let running = start(&mut client, parent, "main-running").await;
    wait_for_request(&server, 2).await;
    let child = attach(&mut client, parent, home.path(), legacy(false)).await;
    resume(&mut client, &child, parent, legacy(false)).await;
    ask(&mut client, &child, "side-only").await;
    client
        .rpc(
            "thread/name/set",
            json!({"threadId":child,"name":"side-only"}),
        )
        .await;
    server.release();
    client.completed(&running).await;
    ask(&mut client, parent, "main-after").await;
    check_history(&mut client, parent, &child).await;
    client.stop().await;
    let mut client = Client::start(executable, home.path()).await;
    resume(&mut client, &child, parent, legacy(false)).await;
    ask(&mut client, &child, "side-follow-up").await;
    check_interrupt(&mut client, &server, &child, parent).await;
    client.stop().await;
    check_requests(&server.bodies.lock().unwrap());
}

async fn attach(client: &mut Client, parent: &str, home: &Path, tools: side_chat::Tools) -> String {
    let meta = client
        .rpc(
            "thread/read",
            json!({"threadId":parent,"includeTurns":false}),
        )
        .await;
    assert!(side_chat::supported(&meta["thread"], parent));
    let mut fork = side_chat::fork_params(parent, Some(MODEL), None, tools);
    let config = client
        .rpc("config/read", json!({"includeLayers":false,"cwd":home}))
        .await;
    side_chat::disable_servers(&mut fork, &config).unwrap();
    let result = client.rpc("thread/fork", fork).await;
    let child = result["thread"]["id"].as_str().unwrap();
    assert!(side_chat::belongs_to(&result["thread"], parent));
    child.to_owned()
}

fn managed(access: AccessMode) -> side_chat::Tools {
    side_chat::Tools {
        local_tools: true,
        access: Some(access),
    }
}

#[tokio::test]
#[ignore = "Set CODEX_GUI_TEST_CLI to an installed Codex binary; loopback fixture only"]
async fn real_cli_side_chat_switches_to_manual_approval_on_the_same_thread() {
    let executable = std::env::var_os("CODEX_GUI_TEST_CLI").unwrap();
    let executable = Path::new(&executable);
    let server = fixture::Server::local(model_catalog(executable).await);
    let home = tempfile::tempdir().unwrap();
    write_config(home.path(), &server.url);
    let mut client = Client::start(executable, home.path()).await;
    let started = client.rpc("thread/start", json!({
        "cwd":home.path(), "model":MODEL, "sandbox":"read-only", "approvalPolicy":"on-request"
    })).await;
    let parent = started["thread"]["id"].as_str().unwrap();
    ask(&mut client, parent, "parent").await;
    let full = managed(AccessMode::DangerFullAccess);
    let child = attach(&mut client, parent, home.path(), full).await;
    resume(&mut client, &child, parent, full).await;
    let first = run_side_command(&mut client, &server, &child, full).await;
    client.completed(&first).await;
    let marker = home.path().join("side-access-fixture.txt");
    assert!(marker.is_file());
    std::fs::remove_file(&marker).unwrap();

    let manual = managed(AccessMode::ReadOnly);
    resume(&mut client, &child, parent, manual).await;
    let second = run_side_command(&mut client, &server, &child, manual).await;
    let event = timeout(TIMEOUT, async {
        loop {
            let event = client.read().await;
            assert_ne!(
                event["method"], "turn/completed",
                "Expected a manual approval"
            );
            if event["method"] == "item/commandExecution/requestApproval" {
                break event;
            }
        }
    })
    .await
    .unwrap();
    assert_eq!(event["params"]["threadId"], child);
    assert_eq!(event["params"]["turnId"], second);
    client
        .write(json!({"id":event["id"],"result":{"decision":"decline"}}))
        .await;
    client.completed(&second).await;
    assert!(!marker.exists());
    client.stop().await;
}

async fn run_side_command(
    client: &mut Client,
    server: &fixture::Server,
    child: &str,
    tools: side_chat::Tools,
) -> String {
    let params = side_chat::turn_params(side_chat::Prompt {
        side_id: child.to_owned(),
        model: Some(MODEL.into()),
        text: "Write the temporary test marker.".into(),
        tools,
        ..Default::default()
    })
    .unwrap();
    let index = server.response_count();
    server.hold_next();
    let result = client.rpc("turn/start", params).await;
    wait_for_request(server, index + 1).await;
    let code_mode = check_local_tools(&server.bodies.lock().unwrap()[index], true);
    let mut args = json!({"cmd":"echo fixture > side-access-fixture.txt"});
    if tools.access == Some(AccessMode::ReadOnly) {
        args["sandbox_permissions"] = "require_escalated".into();
        args["justification"] = "Write the temporary test marker?".into();
    }
    server.release_tool(code_mode, "exec_command", args);
    result["turn"]["id"].as_str().unwrap().to_owned()
}

/// Responses Lite moves the tool declarations into an additional_tools input item.
/// Attached threads can also inherit the parent's declarations and then revoke specific tools.
fn check_local_tools(body: &Value, enabled: bool) -> bool {
    let tools = body["input"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["type"] == "additional_tools")
        .map_or(&body["tools"], |item| &item["tools"]);
    let entries = tools.as_array().map(Vec::as_slice).unwrap_or_default();
    let code_mode = entries.iter().any(|tool| tool["name"] == "functions");
    for name in ["exec_command", "view_image"] {
        let active = if code_mode {
            let revoked = body["input"].as_array().unwrap().iter().any(|item| {
                item["role"] == "developer"
                    && item["content"]
                        .to_string()
                        .contains(&format!("- Tool: tools.{name}"))
            });
            !revoked
                && tools
                    .to_string()
                    .contains(&format!("declare const tools: {{ {name}("))
        } else {
            entries.iter().any(|item| item["name"] == name)
        };
        assert_eq!(active, enabled, "Unexpected availability of {name}");
    }
    code_mode
}

#[tokio::test]
#[ignore = "Set CODEX_GUI_TEST_CLI to an installed Codex binary; loopback fixture only"]
async fn real_cli_side_chat_accepts_an_image_and_runs_a_local_command() {
    let executable = std::env::var_os("CODEX_GUI_TEST_CLI").unwrap();
    let executable = Path::new(&executable);
    let mut catalog = model_catalog(executable).await;
    let mut vision = catalog["models"][0].clone();
    vision["slug"] = json!(VISION_MODEL);
    vision["display_name"] = json!("Side vision fixture");
    catalog["models"].as_array_mut().unwrap().push(vision);
    let server = fixture::Server::local(catalog);
    let home = tempfile::tempdir().unwrap();
    std::fs::write(
        home.path().join("local-tool-fixture.txt"),
        "side-chat-tool-ok",
    )
    .unwrap();
    write_config(home.path(), &server.url);
    let mut client = Client::start(executable, home.path()).await;
    let started = client
        .rpc(
            "thread/start",
            json!({"cwd":home.path(),"model":MODEL,
        "sandbox":"read-only","approvalPolicy":"never"}),
        )
        .await;
    let parent = started["thread"]["id"].as_str().unwrap();
    ask(&mut client, parent, "parent").await;
    let child = attach(&mut client, parent, home.path(), legacy(true)).await;
    resume(&mut client, &child, parent, legacy(true)).await;
    ask_with_image(&mut client, &server, &child, home.path()).await;
    let page = client
        .rpc("thread/turns/list", side_chat::turns_params(&child, None))
        .await;
    // Leave the parent model unspecified so an accidental change cannot be hidden by the test.
    let follow_up = client
        .rpc(
            "turn/start",
            json!({"threadId":parent,"input":[{"type":"text","text":"parent again"}]}),
        )
        .await;
    client
        .completed(follow_up["turn"]["id"].as_str().unwrap())
        .await;
    client.stop().await;
    check_image_turn(&child, &page, &server.bodies.lock().unwrap());
}

async fn ask_with_image(client: &mut Client, server: &fixture::Server, child: &str, home: &Path) {
    let png = include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/icons/32x32.png"));
    let image = format!("data:image/png;base64,{}", STANDARD.encode(png));
    let local_image = home.join("local-tool-fixture.png");
    let other = include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/icons/128x128.png"));
    std::fs::write(&local_image, other).unwrap();
    server.hold_next();
    let params = side_chat::turn_params(side_chat::Prompt {
        side_id: child.to_owned(),
        model: Some(VISION_MODEL.into()),
        tools: legacy(true),
        images: vec![image],
        ..Default::default()
    })
    .unwrap();
    let result = client.rpc("turn/start", params).await;
    wait_for_request(server, 2).await;
    let code_mode = check_local_tools(&server.bodies.lock().unwrap()[1], true);
    let command = if cfg!(windows) {
        "Get-Content -LiteralPath local-tool-fixture.txt"
    } else {
        "cat local-tool-fixture.txt"
    };
    server.hold_next();
    server.release_tool(code_mode, "exec_command", json!({"cmd":command}));
    wait_for_request(server, 3).await;
    server.release_tool(code_mode, "view_image", json!({"path":local_image}));
    client
        .completed(result["turn"]["id"].as_str().unwrap())
        .await;
}

fn check_image_turn(child: &str, page: &Value, bodies: &[Value]) {
    assert_eq!(bodies[0]["model"], MODEL);
    assert_eq!(bodies[1]["model"], VISION_MODEL);
    assert_eq!(bodies[2]["model"], VISION_MODEL);
    assert_eq!(bodies[3]["model"], VISION_MODEL);
    assert_eq!(bodies[4]["model"], MODEL);
    let main = bodies[4]["input"].to_string();
    assert!(!main.contains("side-chat-tool-ok"));
    assert!(!main.contains("local-tool-fixture"));
    assert!(!main.contains("input_image"));
    assert!(bodies[1]["input"].to_string().contains("input_image"));
    assert!(page["data"].to_string().contains("data:image/"), "{page}");
    let mut turn = page["data"][0].clone();
    side_chat::visible_turn(&mut turn, child);
    let items = turn["items"].as_array().unwrap();
    assert!(
        items
            .iter()
            .any(|item| item["type"] == "commandExecution" && item["status"] == "completed"),
        "Expected the sandbox to read the local fixture: {}",
        bodies[2]["input"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item.get("output").is_some())
            .map(|item| &item["output"])
            .unwrap_or(&Value::Null)
    );
    assert!(items.iter().any(|item| item["type"] == "imageView"));
    let command = items
        .iter()
        .find(|item| item["type"] == "commandExecution")
        .unwrap();
    assert!(command["commandPreview"]
        .as_str()
        .unwrap()
        .contains("local-tool-fixture.txt"));
    assert_eq!(command["detailsRef"]["threadId"], child);
    assert_eq!(command["detailsRef"]["turnId"], turn["id"]);
    assert!(command.get("command").is_none());
    assert!(!turn.to_string().contains("local-tool-fixture.png"));
    assert!(!turn.to_string().contains("side-chat-tool-ok"));
    for (body, expected) in [
        (&bodies[2], "side-chat-tool-ok"),
        (&bodies[3], "input_image"),
    ] {
        assert!(
            body["input"]
                .as_array()
                .unwrap()
                .iter()
                .any(|item| matches!(
                    item["type"].as_str(),
                    Some("function_call_output" | "custom_tool_call_output")
                ) && item["output"].to_string().contains(expected)),
            "Missing tool response: {expected}"
        );
    }
}

async fn check_interrupt(client: &mut Client, server: &fixture::Server, child: &str, parent: &str) {
    server.hold_next();
    let turn = start(client, child, "side-interrupt").await;
    wait_for_request(server, 6).await;
    client
        .rpc("turn/interrupt", json!({"threadId":child, "turnId":turn}))
        .await;
    timeout(TIMEOUT, async {
        loop {
            let page = client
                .rpc("thread/turns/list", side_chat::turns_params(child, None))
                .await;
            if page["data"][0]["id"] == turn && page["data"][0]["status"] == "interrupted" {
                return;
            }
            sleep(Duration::from_millis(30)).await;
        }
    })
    .await
    .unwrap();
    client
        .rpc(
            "thread/resume",
            json!({"threadId":parent, "excludeTurns":true}),
        )
        .await;
    ask(client, parent, "main-after-stop").await;
}

fn check_requests(bodies: &[Value]) {
    for index in [2, 4, 5] {
        check_local_tools(&bodies[index], false);
    }
    let input = |n: usize| bodies[n]["input"].to_string();
    for marker in ["main-first", "main-running", "side-only"] {
        assert!(input(2).contains(marker), "Missing {marker}");
        assert!(input(4).contains(marker), "Missing {marker} on resume");
    }
    assert!(input(3).contains("main-after"));
    assert!(!input(3).contains("side-only"));
    assert!(!input(4).contains("main-after"));
    assert!(input(6).contains("main-after-stop"));
    assert!(!input(6).contains("side-interrupt"));
}

async fn check_history(client: &mut Client, parent: &str, child: &str) {
    let page = client
        .rpc("thread/list", side_chat::list_params(parent, None))
        .await;
    let list = side_chat::list_page(parent, &page).unwrap();
    assert_eq!(list["data"][0]["name"], "side-only");
    let ordinary = client
        .rpc(
            "thread/list",
            json!({"modelProviders":[], "archived":false}),
        )
        .await;
    assert!(!ordinary["data"]
        .as_array()
        .unwrap()
        .iter()
        .any(|row| row["id"] == child));
    let page = client
        .rpc("thread/turns/list", side_chat::turns_params(child, None))
        .await;
    assert_eq!(page["data"].as_array().map(Vec::<Value>::len), Some(1));
    assert!(!page["data"].to_string().contains("main-first"));
}

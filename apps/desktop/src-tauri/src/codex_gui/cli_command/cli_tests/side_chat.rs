//! Verify real Codex history isolation while the main turn is waiting on the model.
use super::{fixture, model_catalog, write_config, Client, TIMEOUT};
use crate::codex_gui::side_chat;
use serde_json::{json, Value};
use std::path::Path;
use tokio::time::{sleep, timeout, Duration};

const MODEL: &str = "gui-proxy-fixture";

async fn start(client: &mut Client, thread: &str, text: &str) -> String {
    let params =
        side_chat::turn_params(thread.into(), text.into(), Some(MODEL.into()), None).unwrap();
    let result = client.rpc("turn/start", params).await;
    result["turn"]["id"].as_str().unwrap().to_owned()
}

async fn ask(client: &mut Client, thread: &str, text: &str) {
    let turn = start(client, thread, text).await;
    client.completed(&turn).await;
}

async fn wait_for_request(server: &fixture::Server, count: usize) {
    timeout(TIMEOUT, async {
        while server.response_count() < count {
            sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
}

async fn resume(client: &mut Client, id: &str, parent: &str) {
    // The host rechecks the on-disk relationship on every send, including the very first one.
    let meta = client
        .rpc("thread/read", json!({"threadId":id,"includeTurns":false}))
        .await;
    assert_eq!(meta["thread"]["id"], id);
    assert!(side_chat::belongs_to(&meta["thread"], parent));
    let mut params = side_chat::thread_params(id, Some(MODEL));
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
    let child = attach(&mut client, parent, home.path()).await;
    resume(&mut client, &child, parent).await;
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
    resume(&mut client, &child, parent).await;
    ask(&mut client, &child, "side-follow-up").await;
    check_interrupt(&mut client, &server, &child, parent).await;
    client.stop().await;
    check_requests(&server.bodies.lock().unwrap());
}

async fn attach(client: &mut Client, parent: &str, home: &Path) -> String {
    let meta = client
        .rpc(
            "thread/read",
            json!({"threadId":parent,"includeTurns":false}),
        )
        .await;
    assert!(side_chat::supported(&meta["thread"], parent));
    let mut fork = side_chat::fork_params(parent, Some(MODEL), None);
    let config = client
        .rpc("config/read", json!({"includeLayers":false,"cwd":home}))
        .await;
    side_chat::disable_servers(&mut fork, &config).unwrap();
    let result = client.rpc("thread/fork", fork).await;
    let child = result["thread"]["id"].as_str().unwrap();
    assert!(side_chat::belongs_to(&result["thread"], parent));
    child.to_owned()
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
        let tools = &bodies[index]["tools"];
        assert!(
            tools.is_null() || tools.as_array().is_some_and(Vec::is_empty),
            "Side tools: {tools}"
        );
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

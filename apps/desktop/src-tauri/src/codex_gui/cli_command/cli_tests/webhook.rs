//! Exercise project isolation against the installed CLI, including its actual stored path spelling.
use super::{fixture, model_catalog, write_config, Client, TIMEOUT};
use crate::codex_gui::{group_members, platform, webhook};
use serde_json::json;
use std::path::Path;
use tokio::time::{sleep, timeout, Duration};

async fn create(client: &mut Client, cwd: &Path, text: &str) -> String {
    std::fs::create_dir(cwd).unwrap();
    let started = client
        .rpc(
            "thread/start",
            json!({"cwd":cwd, "model":"gui-proxy-fixture",
                "sandbox":"read-only", "approvalPolicy":"never"}),
        )
        .await;
    let id = started["thread"]["id"].as_str().unwrap();
    append(client, id, text).await;
    id.to_owned()
}

async fn append(client: &mut Client, id: &str, text: &str) {
    let turn = client
        .rpc(
            "turn/start",
            json!({
                "threadId":id, "input":[{"type":"text","text":text}]
            }),
        )
        .await;
    client.completed(turn["turn"]["id"].as_str().unwrap()).await;
}

async fn list(client: &mut Client, path: &str, id: &str) {
    let (method, params) = webhook::list_request(None, None, Some(path)).unwrap();
    timeout(TIMEOUT, async {
        loop {
            let reply = client.rpc(method, params.clone()).await;
            let rows = reply["data"].as_array().unwrap();
            if !rows.is_empty() {
                assert_eq!(rows.len(), 1, "{reply}");
                assert_eq!(rows[0]["id"], id);
                break;
            }
            sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("persisted conversation not found by project");
}

#[tokio::test]
#[ignore = "Set CODEX_GUI_TEST_CLI to an installed Codex binary; loopback fixture only"]
async fn real_cli_webhook_projects_are_isolated_and_survive_resume() {
    let executable = std::env::var_os("CODEX_GUI_TEST_CLI").unwrap();
    let executable = Path::new(&executable);
    let server = fixture::Server::local(model_catalog(executable).await);
    let home = tempfile::tempdir().unwrap();
    let home = home.path();
    write_config(home, &server.url);
    let mut client = Client::start(executable, home).await;
    let one = home.join("Folder A");
    let two = home.join("Folder A-other");
    let first = create(&mut client, &one, "review one").await;
    let second = create(&mut client, &two, "review two").await;
    list(&mut client, one.to_str().unwrap(), &first).await;
    list(&mut client, two.to_str().unwrap(), &second).await;
    let projects =
        group_members::index::project_paths(home, &home.join("private"), Default::default())
            .unwrap()
            .map(|p| platform::comparable_path(&p))
            .collect::<Vec<_>>();
    assert_eq!(projects.len(), 2);
    let expected = platform::comparable_path(one.to_str().unwrap());
    assert!(projects.contains(&expected));
    client.stop().await;
    let mut client = Client::start(executable, home).await;
    let resumed = client.rpc("thread/resume", json!({"threadId":first})).await;
    let path = resumed["thread"]["cwd"].as_str().unwrap();
    assert_eq!(platform::comparable_path(path), expected);
    append(&mut client, &first, "follow up").await;
    for (id, count) in [(&first, 2), (&second, 1)] {
        let reply = client
            .rpc("thread/read", json!({"threadId":id,"includeTurns":true}))
            .await;
        assert_eq!(reply["thread"]["turns"].as_array().unwrap().len(), count);
    }
    client.stop().await;
    assert_eq!(server.response_count(), 3);
}

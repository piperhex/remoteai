//! Real app-server, temporary GUI state and a loopback provider that only replies with text.
use super::*;
use crate::codex_gui::{
    cli_command::cli_tests::local_model,
    client::reader_tests::{connection_retry::official::attach_cli, events},
    conversation_tools::protocol::Tool,
    web,
};
use futures_util::FutureExt;
use std::panic::{resume_unwind, AssertUnwindSafe};

async fn child(app: &AppHandle, home: &Path, request_id: &str) -> Value {
    let args = Create {
        request_id: request_id.into(),
        message: "Hello.".into(),
        cwd: Some(home.to_string_lossy().into_owned()),
        title: Some("Access fixture".into()),
        model: Some("gui-proxy-fixture".into()),
        effort: Some(Effort::Low),
        caller: None,
        inherited_access: Some(DangerFullAccess),
    };
    conversation_tools::execute_local(app.clone(), Tool::Mutate(Mutation::Create(args)))
        .await
        .unwrap()
}

async fn idle(app: &AppHandle, client: &Client, cursor: &Value, receipt: &Value) -> Value {
    assert_eq!(receipt["status"], "sent", "{receipt}");
    let id = receipt["threadId"].as_str().unwrap();
    timeout(Duration::from_secs(30), async {
        // The live completion event and the final rollout record are published separately.
        // A partially written turn can still appear interrupted in thread/read.
        loop {
            if let Some(done) = events(app, cursor).into_iter().find(|e| {
                e["method"] == "turn/completed"
                    && e["params"]["threadId"] == id
                    && e["params"]["turn"]["id"] == receipt["turnId"]
            }) {
                assert_eq!(done["params"]["turn"]["status"], "completed", "{done}");
                break;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        loop {
            let history = client
                .request("thread/read", json!({"threadId": id, "includeTurns": true}))
                .await;
            if let Ok(history) = history {
                let thread = &history["thread"];
                let latest = thread["turns"].as_array().and_then(|turns| turns.last());
                if latest.is_some_and(|turn| {
                    turn["id"] == receipt["turnId"]
                        && turn["status"] == "completed"
                        && thread["status"]["type"] == "idle"
                }) {
                    return client.context_snapshot(id).await.unwrap();
                }
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .unwrap()
}

fn check_model_requests(requests: &[Value], id: &str) {
    assert!(!requests.is_empty());
    for body in requests {
        let meta: Value = serde_json::from_str(
            body["client_metadata"]["x-codex-turn-metadata"]
                .as_str()
                .unwrap(),
        )
        .unwrap();
        assert_eq!(meta["sandbox_mode"], "read-only");
        assert_eq!(meta["thread_id"], id);
    }
}

async fn webhook_append(app: &AppHandle, id: &str, cwd: &Path) -> Value {
    let call = serde_json::from_value(json!({
        "action":"conversation.append", "requestId":"isolated-hook", "threadId": id,
        "message":"Hello again.", "cwd": cwd,
    }))
    .unwrap();
    let mutation = prepare_mutation(call, async { panic!("unexpected draft read") })
        .await
        .unwrap();
    mutation.validate().unwrap();
    conversation_tools::execute_local(app.clone(), Tool::Mutate(mutation))
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "Set CODEX_GUI_TEST_CLI to an installed Codex binary; loopback fixtures only"]
async fn official_cli_enforces_the_saved_downgrade_on_both_append_paths() {
    let home = tempfile::tempdir().unwrap();
    let app = retry_app(home.path());
    let app = app.handle();
    assert_eq!(
        app.path().app_data_dir().unwrap(),
        home.path().join("app-data")
    );
    let requests = local_model(home.path()).await;
    let client = attach_cli(app, home.path()).await;
    bind(app, client.clone()).await;
    let probe = AssertUnwindSafe(async {
        for path in ["mcp", "webhook"] {
            let cursor = json!(web::poll(app, None, None).unwrap())["cursor"].clone();
            let receipt = child(app, home.path(), path).await;
            let initial = idle(app, &client, &cursor, &receipt).await;
            assert_eq!(initial["sandbox"]["type"], "dangerFullAccess");
            assert_eq!(initial["approvalPolicy"], "never");
            let id = receipt["threadId"].as_str().unwrap();
            save(app, id, ReadOnly).await;
            let before = requests().len();
            let sent = match path {
                "mcp" => append(app.clone(), id).await,
                _ => webhook_append(app, id, home.path()).await,
            };
            let grant = idle(app, &client, &cursor, &sent).await;
            assert_eq!(
                grant["sandbox"],
                json!({"type":"readOnly","networkAccess":false})
            );
            assert_eq!(grant["approvalPolicy"], "on-request");
            assert_eq!(grant["approvalsReviewer"], "user");
            check_model_requests(&requests()[before..], id);
        }
    })
    .catch_unwind();
    // Stop the CLI before dropping its loopback model and temporary home, including on failure.
    let outcome = timeout(Duration::from_secs(90), probe).await;
    client.stop().await;
    if let Err(panic) = outcome.expect("CLI access checks timed out") {
        resume_unwind(panic);
    }
}

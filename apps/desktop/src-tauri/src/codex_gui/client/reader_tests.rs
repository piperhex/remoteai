use super::*;
use crate::codex_gui::{git, web, GuiState};
use std::{path::Path, process::Stdio};

pub(in crate::codex_gui) mod connection_retry;
mod context_settings;

// One real pair of pipes carries the start acknowledgement, lifecycle, output, approval and RPC reply.
const SERVER: &str = r#"
const lines = require('node:readline').createInterface({input: process.stdin});
const send = value => console.log(JSON.stringify(value));
const event = (method, params, id) => send({method, params: {threadId:'thread', ...params}, id});
let decision, cwd, starts = 0, rejoining = false;
const imageOverrides = [];
lines.on('line', line => {
    const {id, method, params, result} = JSON.parse(line);
    if (!method) { decision = result.decision; return; }
    const turn = {id:'first',status:'inProgress'};
    if (method === 'turn/start') {
        starts++;
        event('turn/started', {turn});
        return send({id, result:{turn}});
    }
    if (method === 'test/waitForCapacity') {
        cwd = params.cwd;
        event('turn/started', {turn: {id:'busy', status:'inProgress'}});
        event('error', {turnId:'busy', willRetry:true, error:{message:'Reconnecting...',retryAtMs:params.retryAtMs}});
    }
    if (method === 'thread/read' && cwd) return send({id,result:{thread:{id:'thread',cwd}}});
    if (method === 'thread/resume' && cwd) {
        if (rejoining) imageOverrides.push(params.config['features.image_generation'] ?? null);
        rejoining = false;
        return send({id, result: {
            thread: {id:'thread', cwd, status:{type:'idle'}}, model: 'fixture', modelProvider: params.modelProvider,
            cwd, sandbox: {type:'readOnly'}
        }});
    }
    if (method === 'thread/unsubscribe') {
        rejoining = true;
        send({id, result:{status:'unsubscribed'}});
        return event('thread/closed', {});
    }
    if (method === 'test/imageOverrides') return send({id, result:imageOverrides});
    if (method === 'turn/interrupt') {
        event('turn/completed', {turn:{id:params.turnId,status:'interrupted'}});
    }
    if (method === 'test/countStarts') return send({id,result:starts});
    if (method === 'test/command') {
        event('item/completed', {turnId:'first', item:{id:'cmd',type:'commandExecution',status:'failed'}});
    }
    if (method === 'test/complete') {
        event('item/started', {turnId:'first',item:{id:'edit',type:'fileChange',changes:[],status:'inProgress'}});
        event('turn/diff/updated', {turnId:'first',diff:'diff --git a/file b/file\n+after\n'});
        event('turn/completed', {turn:{...turn,status:'completed'}});
        event('turn/started', {turn:{id:'next',status:'inProgress'}});
        event('item/agentMessage/delta', {turnId:'next',itemId:'answer',delta:'next output'});
        event('item/commandExecution/requestApproval', {turnId:'next'}, 'approval');
    }
    send({id, result:{method,decision}});
});
"#;

fn linked_checkout(root: &Path) -> PathBuf {
    let checkout = root.join("linked");
    for args in [
        vec!["init"],
        vec![
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "--allow-empty",
            "-m",
            "base",
        ],
        vec![
            "worktree",
            "add",
            "--detach",
            checkout.to_str().unwrap(),
            "HEAD",
        ],
    ] {
        let output = git::run(root, &args).unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
    checkout
}

async fn attach(app: &AppHandle, home: &Path) -> Arc<Client> {
    attach_server(app, home, SERVER).await
}

pub(in crate::codex_gui) async fn attach_server(
    app: &AppHandle,
    home: &Path,
    fixture: &str,
) -> Arc<Client> {
    let mut command = tokio::process::Command::new("node");
    command.args(["-e", fixture]);
    attach_process(app, home, command).await
}

async fn attach_process(
    app: &AppHandle,
    home: &Path,
    mut command: tokio::process::Command,
) -> Arc<Client> {
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    crate::codex_gui::platform::hide_window(&mut command);
    let server = startup::ServerProcess {
        process: command.spawn().unwrap(),
        plugin_host: crate::windows_plugin_host::Host::start(home).unwrap(),
    };
    let client = Client::attach(app.clone(), home.into(), home.join("scratch"), server)
        .await
        .unwrap();
    client.activate();
    client
}

pub(in crate::codex_gui) fn events(app: &AppHandle, cursor: &Value) -> Vec<Value> {
    let cursor = serde_json::from_value(cursor.clone()).unwrap();
    let batch = json!(web::poll(app, Some(cursor), None).unwrap());
    batch["events"]
        .as_array()
        .unwrap()
        .iter()
        .map(|event| event["payload"].clone())
        .collect()
}

async fn check_reader(client: &Client, checkout: &Path) {
    let start = client
        .request_raw("turn/start", json!({"threadId":"thread","cwd":checkout}))
        .await
        .unwrap();
    assert_eq!(start["turn"]["id"], "first");
    std::fs::write(checkout.join("file"), "after").unwrap();
    client.request_raw("test/command", json!({})).await.unwrap();
    let result = client
        .request_raw("test/complete", json!({}))
        .await
        .unwrap();
    assert_eq!(result["method"], "test/complete");
    assert_eq!(client.active_turns.lock().await["thread"], "next");
    assert_eq!(
        client
            .live_item("thread", "next", "answer")
            .unwrap()
            .unwrap()["text"],
        "next output"
    );
    assert_eq!(
        client.pending_approvals().await[0].id,
        Some(json!("approval"))
    );
    client
        .respond(serde_json::from_value(json!({"id":"approval","decision":"decline"})).unwrap())
        .await
        .unwrap();
    let reply = client
        .request_raw("test/decision", json!({}))
        .await
        .unwrap();
    assert_eq!(reply["decision"], "decline");
}

#[tokio::test]
async fn locked_journals_leave_the_same_app_server_reader_responsive() {
    let mut context = tauri::test::mock_context(tauri::test::noop_assets());
    context.config_mut().app.windows.clear();
    let app = tauri::Builder::default()
        .any_thread()
        .manage(GuiState::default())
        .manage(web::WebEventState::default())
        .build(context)
        .unwrap();
    let app = app.handle();
    crate::cloud::initialize_push_routing(app, &Default::default());
    let home = tempfile::tempdir().unwrap();
    let repo = tempfile::tempdir().unwrap();
    let checkout = linked_checkout(repo.path());
    let cursor = json!(web::poll(app, None, None).unwrap())["cursor"].clone();
    let client = attach(app, home.path()).await;
    let locks = ["turn-reviews.sqlite", "remoteai-task-recovery.db"].map(|file| {
        let db = rusqlite::Connection::open(home.path().join(file)).unwrap();
        db.execute_batch("BEGIN EXCLUSIVE").unwrap();
        db
    });
    timeout(Duration::from_secs(3), check_reader(&client, &checkout))
        .await
        .expect("stdout waited for a journal while its SQLite write lock was held");
    let before = events(app, &cursor);
    assert_eq!(
        before
            .iter()
            .filter(|e| e["method"] == "turn/completed")
            .count(),
        1
    );
    assert!(before.iter().all(|e| e["method"] != "turn/review/updated"));
    drop(locks);
    timeout(Duration::from_secs(10), client.wait_for_reviews("thread"))
        .await
        .unwrap();
    let after = events(app, &cursor);
    let mut updates = after
        .iter()
        .filter(|e| e["method"] == "turn/review/updated")
        .map(|event| &event["params"]["review"]);
    let live = updates.next().unwrap();
    assert_eq!(live["turnId"], "first");
    assert_eq!(
        live["fields"]["workspaceObservation"]["paths"],
        json!(["file"])
    );
    assert!(live["fields"].get("savedReviewResult").is_none());
    let review = updates.next().unwrap();
    assert_eq!(review["turnId"], "first");
    assert_eq!(review["fields"]["savedReviewResult"], "net");
    assert_eq!(review["fields"]["reviewIncomplete"], false);
    assert_eq!(
        review["fields"]["workspaceObservation"]["paths"],
        json!(["file"])
    );
    assert_eq!(
        after
            .iter()
            .filter(|e| e["method"] == "turn/completed")
            .count(),
        1
    );
    client.recovery.access(|_| Ok(())).await.unwrap();
    let db = rusqlite::Connection::open(home.path().join("remoteai-task-recovery.db")).unwrap();
    let active: String = db
        .query_row("SELECT turn_id FROM active_turns", [], |row| row.get(0))
        .unwrap();
    assert_eq!(active, "next");
    client.stop().await;
}

pub(in crate::codex_gui) fn retry_app(home: &Path) -> tauri::App {
    let mut context = tauri::test::mock_context(tauri::test::noop_assets());
    context.config_mut().app.windows.clear();
    let app = tauri::Builder::default()
        .any_thread()
        .manage(tauri::path::AppDataDirectory(home.join("app-data")))
        .manage(crate::codex_gui::context_settings::ContextSettingsState::default())
        .manage(GuiState::default())
        .manage(web::WebEventState::default())
        .build(context)
        .unwrap();
    crate::cloud::initialize_push_routing(app.handle(), &Default::default());
    app
}

async fn select_image_account(app: &AppHandle, plan: &str) {
    use crate::local_proxy::gui_images::{codex_gui_set_image_account, ImageSelection};
    let auth = json!({"tokens":{"access_token":"fixture","user_id":plan,"plan_type":plan}});
    let id = crate::auth::account_fields(&auth).unwrap().3;
    let paths = crate::storage::resolve_paths(app).unwrap();
    crate::storage::write_json_atomic(&crate::storage::managed_auth_path(&paths, &id), &auth)
        .unwrap();
    codex_gui_set_image_account(app.clone(), ImageSelection::Account { id })
        .await
        .unwrap();
}

#[tokio::test]
async fn simultaneous_capacity_clicks_interrupt_the_waiting_turn_and_continue_once() {
    let home = tempfile::tempdir().unwrap();
    let app = retry_app(home.path());
    let client = attach(app.handle(), home.path()).await;
    let at = 180_000;
    let params = json!({"threadId":"thread","turnId":"busy","retryAtMs":at});
    client
        .request_raw(
            "test/waitForCapacity",
            json!({"retryAtMs":at,"cwd":home.path()}),
        )
        .await
        .unwrap();
    assert_eq!(
        client.retry_capacity(&params, |_| None).await.unwrap(),
        false
    );
    select_image_account(app.handle(), "free").await;
    let (one, two) = tokio::join!(
        client.retry_capacity(&params, |_| Some(at)),
        client.retry_capacity(&params, |_| Some(at)),
    );
    assert_ne!(
        one.unwrap().as_bool().unwrap(),
        two.unwrap().as_bool().unwrap()
    );
    assert_eq!(
        client
            .request_raw("test/countStarts", json!({}))
            .await
            .unwrap(),
        1
    );
    client
        .request_raw("test/waitForCapacity", json!({"cwd":home.path()}))
        .await
        .unwrap();
    let id = client.error_history_record("thread", |turn| {
        turn.unwrap()["retryError"]["eventId"].clone()
    });
    let request = json!({"threadId":"thread","turnId":"busy","errorId":id});
    select_image_account(app.handle(), "plus").await;
    assert_eq!(
        client
            .request(
                "gui/retryStream",
                json!({"threadId":"thread","turnId":"busy",
        "errorId":"expired"})
            )
            .await
            .unwrap(),
        false
    );
    let (one, two) = tokio::join!(
        client.request("gui/retryStream", request.clone()),
        client.request("gui/retryStream", request)
    );
    assert_ne!(one.unwrap(), two.unwrap());
    assert_eq!(
        client
            .request_raw("test/countStarts", json!({}))
            .await
            .unwrap(),
        2
    );
    // Each winning retry rejoins exactly once, first restricting generation and then restoring it.
    assert_eq!(
        client
            .request_raw("test/imageOverrides", json!({}))
            .await
            .unwrap(),
        json!([false, null])
    );
    client.stop().await;
}

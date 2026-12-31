//! Exercise the actual GUI settings command, dispatch gate and final preflight using isolated pipes.
use super::*;
use crate::codex_gui::{
    client::reader_tests::{attach_server, retry_app},
    conversation_tools,
    model_settings::{codex_gui_set_model_settings, Effort, ModelSettingsState},
    protocol::AccessMode::{self, DangerFullAccess, ReadOnly},
    Client,
};
use std::{path::Path, sync::Arc};
use tokio::time::{timeout, Duration};

mod official;

const SERVER: &str = r#"
const lines = require('node:readline').createInterface({input: process.stdin});
const starts = [];
let cwd, mode, release, checked = false;
let sandbox = {type:'dangerFullAccess'}, approvalPolicy='never', approvalsReviewer='user';
lines.on('line', line => {
    const {id, method, params} = JSON.parse(line);
    const reply = result => console.log(JSON.stringify({id, result}));
    if (method === 'test/setup') ({cwd, mode} = params);
    if (method === 'test/trace') return reply({starts, waiting: !!release});
    if (method === 'test/release') { release({}); release = undefined; }
    const thread = {id:'child', cwd, status:{type:'idle'}, turns:[]};
    if (method === 'thread/read') return reply({thread});
    if (method === 'thread/unsubscribe') return reply({status:'notLoaded'});
    if (method === 'thread/settings/update' && params.approvalPolicy) {
        ({sandboxPolicy:sandbox, approvalPolicy, approvalsReviewer} = params);
        if (mode === 'pause') { release = reply; return; }
    }
    if (method === 'thread/resume') {
        if (checked && params.excludeTurns && mode === 'widen') {
            sandbox = {type:'dangerFullAccess'}; approvalPolicy = 'never';
        }
        if (!params.excludeTurns && sandbox.type === 'readOnly') checked = true;
        return reply({thread, cwd, model:'gui-proxy-fixture', sandbox, approvalPolicy, approvalsReviewer});
    }
    if (method === 'turn/start') {
        starts.push({sandbox:params.sandboxPolicy, approval:params.approvalPolicy, reviewer:params.approvalsReviewer});
        return reply({turn:{id:'next'}});
    }
    reply({});
});
"#;

async fn bind(app: &AppHandle, client: Arc<Client>) {
    app.manage(ModelSettingsState::default());
    *app.state::<GuiState>().client.lock().await = Some(client);
}

async fn save(app: &AppHandle, id: &str, access: AccessMode) {
    let selection = ModelSelection {
        model: "gui-proxy-fixture".into(),
        effort: Effort::Low,
    };
    let saved =
        codex_gui_set_model_settings(app.clone(), Some(id.to_owned()), selection, Some(access))
            .await
            .unwrap();
    assert_eq!(json!(saved)["access"], json!(access));
}

async fn append(app: AppHandle, id: &str) -> Value {
    conversation_tools::execute(
        app,
        json!({"name":"gui_send_message", "arguments":{
            "threadId":id, "requestId":"isolated-append", "message":"Say hello."
        }}),
    )
    .await
    .unwrap()
}

async fn trace(client: &Client) -> Value {
    client.request("test/trace", json!({})).await.unwrap()
}

async fn fixture(app: &AppHandle, home: &Path, mode: &str) -> Arc<Client> {
    std::fs::write(home.join("config.toml"), "").unwrap();
    let client = attach_server(app, home, SERVER).await;
    bind(app, client.clone()).await;
    client
        .request("test/setup", json!({"cwd":home, "mode":mode}))
        .await
        .unwrap();
    save(app, "child", DangerFullAccess).await;
    save(app, "child", ReadOnly).await;
    client
}

#[tokio::test]
async fn the_final_engine_snapshot_cannot_restore_full_access() {
    let home = tempfile::tempdir().unwrap();
    let app = retry_app(home.path());
    let client = fixture(app.handle(), home.path(), "widen").await;
    let result = append(app.handle().clone(), "child").await;
    assert!(result.get("error").is_some(), "{result}");
    assert_eq!(trace(&client).await["starts"], json!([]));
    client.stop().await;
}

#[tokio::test]
async fn a_concurrent_permission_edit_waits_for_this_child_only() {
    let home = tempfile::tempdir().unwrap();
    let app = retry_app(home.path());
    let app = app.handle();
    let client = fixture(app, home.path(), "pause").await;
    let pending = tokio::spawn(append(app.clone(), "child"));
    timeout(Duration::from_secs(10), async {
        while trace(&client).await["waiting"] != true {
            assert!(!pending.is_finished());
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    let edit = save(app, "child", DangerFullAccess);
    tokio::pin!(edit);
    assert!(timeout(Duration::from_millis(30), &mut edit).await.is_err());
    timeout(Duration::from_secs(5), save(app, "other", ReadOnly))
        .await
        .unwrap();
    client.request("test/release", json!({})).await.unwrap();
    let result = pending.await.unwrap();
    assert_eq!(result["status"], "sent", "{result}");
    edit.await;
    assert_eq!(
        trace(&client).await["starts"],
        json!([{
            "sandbox":{"type":"readOnly","networkAccess":false},"approval":"on-request","reviewer":"user"
        }])
    );
    client.stop().await;
}

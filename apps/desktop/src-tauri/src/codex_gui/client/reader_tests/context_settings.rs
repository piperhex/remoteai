use super::*;
use crate::codex_gui::context_settings::{
    codex_gui_context_settings, codex_gui_set_context_settings, ContextSettings,
};
use tauri::Manager;

const CONTEXT_SERVER: &str = r#"
const lines = require('node:readline').createInterface({input:process.stdin});
const send = value => console.log(JSON.stringify(value));
const event = (method,params,id) => send({method,params:{threadId:'thread',...params},id});
const trace = [];
let cwd, active = false, rejoining = false;
lines.on('line', line => {
    const {id, method, params} = JSON.parse(line);
    const reply = result => send({id,result});
    if (!method) return;
    if (method === 'test/begin') {
        cwd = params.cwd;
        active = true;
        event('turn/started', {turn:{id:'original',status:'inProgress'}});
        event('item/commandExecution/requestApproval', {turnId:'original'}, 'approval');
    }
    if (method === 'test/finish') {
        active = false;
        event('turn/completed', {turn:{id:'original',status:'completed'}});
    }
    if (method === 'test/trace') return reply(trace);
    if (method === 'thread/read') return reply({thread:{id:'thread',cwd}});
    if (method === 'thread/resume') {
        if (rejoining) trace.push({config:params.config});
        rejoining = false;
        return reply({thread:{id:'thread',cwd,status:{type:active?'active':'idle'}},
            model:'fixture',cwd,sandbox:{type:'readOnly'}});
    }
    if (method === 'thread/unsubscribe') {
        trace.push(method);
        rejoining = true;
        reply({status:'unsubscribed'});
        return event('thread/closed',{});
    }
    if (method === 'turn/interrupt') trace.push(method);
    if (method === 'turn/start') {
        trace.push({input:params.input});
        return reply({turn:{id:'next'}});
    }
    reply({});
});
"#;

async fn save(app: &AppHandle, capacity: Option<u64>) {
    let result =
        codex_gui_set_context_settings(app.clone(), "thread".into(), ContextSettings { capacity })
            .await
            .unwrap();
    assert_eq!(
        json!(result),
        json!({"capacity":capacity, "update":"nextTurn"})
    );
    let read = codex_gui_context_settings(app.clone(), "thread".into())
        .await
        .unwrap();
    assert_eq!(
        json!(read),
        json!({"capacity":capacity, "appliesNextTurn":true})
    );
}

async fn trace(client: &Client) -> Value {
    client.request_raw("test/trace", json!({})).await.unwrap()
}

async fn check_active_turn(app: &AppHandle, home: &Path, client: &Client) {
    client
        .request_raw("test/begin", json!({"cwd":home}))
        .await
        .unwrap();
    save(app, Some(256_000)).await;
    save(app, Some(384_000)).await;
    // A rejected override must leave both the active approval and the last valid selection intact.
    let invalid = ContextSettings { capacity: Some(0) };
    assert!(
        codex_gui_set_context_settings(app.clone(), "thread".into(), invalid)
            .await
            .is_err()
    );
    *app.state::<GuiState>().client.lock().await = None;
    // Opening a second viewer during the same turn must not unload it.
    client
        .request_with_context("thread/resume", json!({"threadId":"thread"}), None)
        .await
        .unwrap();
    assert_eq!(trace(client).await, json!([]));
    assert_eq!(client.active_turns.lock().await["thread"], "original");
    assert_eq!(
        client.pending_approvals().await[0].id,
        Some(json!("approval"))
    );
    client
        .respond(serde_json::from_value(json!({"id":"approval","decision":"decline"})).unwrap())
        .await
        .unwrap();
    client.request_raw("test/finish", json!({})).await.unwrap();
    assert_eq!(trace(client).await, json!([]));
}

async fn check_next_send(app: &AppHandle, client: &Client) {
    let input = json!([{"type":"text","text":"new user message"}]);
    let params = json!({"threadId":"thread","model":"fixture","input":input});
    client
        .request_with_context("turn/start", params.clone(), None)
        .await
        .unwrap();
    let log = trace(client).await;
    assert_eq!(log.as_array().unwrap().len(), 3);
    assert_eq!(log[0], "thread/unsubscribe");
    assert_eq!(log[1]["config"]["model_context_window"], 384_000);
    assert_eq!(log[1]["config"]["model_auto_compact_token_limit"], 345_600);
    assert_eq!(log[2]["input"], input);
    // A change cancelled before the next turn has no effect on the loaded configuration.
    save(app, Some(512_000)).await;
    save(app, Some(384_000)).await;
    client
        .request_with_context("turn/start", params, None)
        .await
        .unwrap();
    let log = trace(client).await;
    assert_eq!(log.as_array().unwrap().len(), 4);
    assert_eq!(log[3]["input"], input);
}

#[tokio::test]
async fn capacity_saves_keep_the_current_turn_and_approval_until_the_next_send() {
    let home = tempfile::tempdir().unwrap();
    let app = retry_app(home.path());
    let client = attach_server(app.handle(), home.path(), CONTEXT_SERVER).await;
    *app.state::<GuiState>().client.lock().await = Some(client.clone());
    check_active_turn(app.handle(), home.path(), &client).await;
    check_next_send(app.handle(), &client).await;
    client.stop().await;
}

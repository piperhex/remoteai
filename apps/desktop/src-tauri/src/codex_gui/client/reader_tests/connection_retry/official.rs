//! Exercise the real engine's failed turn, bounded history read and continuation
//! with an isolated home and a loopback WebSocket server. No external credentials.
use super::*;

const SERVER: &str = r#"
const fs = require('node:fs');
const server = new (require('ws').WebSocketServer)({host:'127.0.0.1',port:0});
server.on('listening',()=>console.log(server.address().port));
let count = 0;
server.on('connection',socket=>socket.on('message',raw=>{
  const request = JSON.parse(raw);
  const send = event => socket.send(JSON.stringify(event));
  const prewarm = request.generate === false;
  if (!prewarm) {
    const texts = request.input.filter(item=>item.role==='user').map(item=>item.content[0].text);
    fs.appendFileSync(process.argv[1], JSON.stringify(texts)+'\n');
    if (++count === 1) return send({type:'error',status:400,error:{type:'invalid_request_error',
      code:'upstream_disconnected',message:'client.proxyWebSocket.interrupted'}});
  }
  const id = 'resp_'+count;
  const output = prewarm ? [] : [{type:'message',id:'msg_1',role:'assistant',phase:'final_answer',
    status:'completed',content:[{type:'output_text',text:'continued-once'}]}];
  send({type:'response.created',response:{id,status:'in_progress'}});
  if(output.length) send({type:'response.output_item.done',output_index:0,item:output[0]});
  send({type:'response.completed',response:{id,status:'completed',output}});
}));
"#;

async fn loopback(home: &Path) -> Child {
    let mut command = tokio::process::Command::new("node");
    command
        .args(["-e", SERVER])
        .arg(home.join("requests.jsonl"))
        .stdout(Stdio::piped())
        .kill_on_drop(true);
    crate::codex_gui::platform::hide_window(&mut command);
    let mut node = command.spawn().unwrap();
    let mut lines = BufReader::new(node.stdout.take().unwrap()).lines();
    let port: u16 = lines.next_line().await.unwrap().unwrap().parse().unwrap();
    std::fs::write(
        home.join("config.toml"),
        format!(
            r#"
model_provider = "codex-switch-gui"
model = "gpt-5.4"
check_for_update_on_startup = false
cli_auth_credentials_store = "file"
[features]
plugins = false
apps = false
[model_providers.codex-switch-gui]
name = "loopback"
base_url = "http://127.0.0.1:{port}/codex-gui/v1"
wire_api = "responses"
experimental_bearer_token = "fixture"
supports_websockets = true
requires_openai_auth = false
request_max_retries = 0
stream_max_retries = 0
"#
        ),
    )
    .unwrap();
    node
}

pub(in crate::codex_gui) async fn attach_cli(app: &AppHandle, home: &Path) -> Arc<Client> {
    let cli = std::env::var_os("CODEX_GUI_TEST_CLI").unwrap();
    let mut command = tokio::process::Command::new(cli);
    command
        .args([
            "app-server",
            "-c",
            context_capacity::UNLOAD_CONFIG,
            "-c",
            "analytics.enabled=false",
        ])
        .current_dir(home)
        .env("CODEX_INTERNAL_ORIGINATOR_OVERRIDE", "codex-tui")
        .env("NO_PROXY", "127.0.0.1")
        .env("GIT_ALLOW_PROTOCOL", "file");
    for name in [
        "USERPROFILE",
        "HOME",
        "APPDATA",
        "LOCALAPPDATA",
        "CODEX_HOME",
    ] {
        command.env(name, home);
    }
    for name in ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"] {
        command.env(name, "http://127.0.0.1:1");
    }
    for name in ["OPENAI_API_KEY", "CODEX_API_KEY", "OPENAI_BASE_URL"] {
        command.env_remove(name);
    }
    let client = attach_process(app, home, command).await;
    client
        .request(
            "initialize",
            crate::codex_gui::identity::initialize_params("0.180.0"),
        )
        .await
        .unwrap();
    client.write(json!({"method":"initialized"})).await.unwrap();
    client
}

#[tokio::test]
#[ignore = "requires the installed CODEX_GUI_TEST_CLI and Node.js with ws"]
async fn official_cli_continues_a_live_proxy_interruption_in_the_same_thread() {
    let home = tempfile::tempdir().unwrap();
    let mut server = loopback(home.path()).await;
    let app = retry_app(home.path());
    let client = attach_cli(app.handle(), home.path()).await;
    let start = client
        .request(
            "thread/start",
            json!({
                "cwd":home.path(),"sandbox":"read-only","approvalPolicy":"never"
            }),
        )
        .await
        .unwrap();
    let thread = start["thread"]["id"].as_str().unwrap();
    let cursor = json!(web::poll(app.handle(), None, None).unwrap())["cursor"].clone();
    client
        .request(
            "turn/start",
            json!({
                "threadId":thread,"input":[{"type":"text","text":"original-once"}]
            }),
        )
        .await
        .unwrap();
    let complete = timeout(Duration::from_secs(20), async {
        loop {
            let completed: Vec<_> = events(app.handle(), &cursor)
                .into_iter()
                .filter(|e| e["method"] == "turn/completed" && e["params"]["threadId"] == thread)
                .map(|e| e["params"]["turn"].clone())
                .collect();
            if completed.len() >= 2 {
                return completed;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(complete[0]["status"], "failed");
    assert_eq!(complete[0]["connectionRetry"]["attempt"], 1);
    assert_ne!(complete[0]["id"], complete[1]["id"]);
    assert_eq!(complete[1]["status"], "completed");
    assert!(!client.connection_retries.pending().await);
    let sent = std::fs::read_to_string(home.path().join("requests.jsonl")).unwrap();
    let turns: Vec<Value> = sent
        .lines()
        .map(|s| serde_json::from_str(s).unwrap())
        .collect();
    assert_eq!(turns.len(), 2);
    let mut expected = turns[0].as_array().unwrap().clone();
    assert_eq!(expected.last().unwrap(), "original-once");
    expected.push("请继续完成刚才中断的任务。".into());
    assert_eq!(turns[1], json!(expected));
    client.stop().await;
    server.kill().await.unwrap();
}

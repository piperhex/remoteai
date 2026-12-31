//! Loopback listeners and real upgrade handshakes. Each fixture runs in a private process
//! with independent history, account files, settings and Codex homes.
use super::*;
use crate::local_proxy::websocket_settings::{proxy_websockets, set_proxy_websockets, Scope};
use tungstenite::{client::IntoClientRequest, protocol::Role, Message, WebSocket};

mod antigravity;
mod cli;
mod disconnect;
mod host_steer;
mod predictions;
mod protocol;
mod routing;
mod service_tier;
mod settings;
mod steer;

type Downstream = WebSocket<TcpStream>;
type Upstream = WebSocket<MockStream>;

struct MockStream {
    tcp: TcpStream,
    _guard: Box<dyn tiny_http::ReadWrite + Send>,
}

impl Read for MockStream {
    fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
        self.tcp.read(bytes)
    }
}

impl Write for MockStream {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.tcp.write(bytes)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.tcp.flush()
    }
}

const GUI_TOKEN: &str = crate::codex_config::LOCAL_PROXY_TOKEN;
const MODEL: &str = "gpt-5.6-sol";
const TIMEOUT: Duration = Duration::from_secs(15);

fn set(fixture: &GuiRuntimeFixture, scope: Scope, enabled: bool) {
    let app = fixture.app.handle().clone();
    let save = set_proxy_websockets(app.clone(), scope, enabled);
    assert_eq!(tauri::async_runtime::block_on(save).unwrap(), enabled);
    assert_eq!(
        tauri::async_runtime::block_on(proxy_websockets(app, scope)).unwrap(),
        enabled
    );
}

fn configure(fixture: &GuiRuntimeFixture) -> String {
    let root = fixture.app.path().app_data_dir().unwrap();
    crate::storage::write_json_atomic(
        &root.join("codex-gui-account.json"),
        &json!({"kind":"provider","id":"gui-runtime"}),
    )
    .unwrap();
    set(fixture, Scope::AgentHub, true);
    set(fixture, Scope::Local, true);
    fixture.external_listener()
}

fn connect(url: &str, token: &str) -> Result<Downstream, u16> {
    connect_thread(url, token, "fixture-thread")
}

fn connect_thread(url: &str, token: &str, thread_id: &str) -> Result<Downstream, u16> {
    let mut request = format!("{}/responses", url.replace("http:", "ws:"))
        .into_client_request()
        .unwrap();
    let headers = request.headers_mut();
    headers.insert("authorization", format!("Bearer {token}").parse().unwrap());
    if !thread_id.is_empty() {
        headers.insert("thread-id", thread_id.parse().unwrap());
    }
    headers.insert(
        "openai-beta",
        "responses_websockets=2026-02-06".parse().unwrap(),
    );
    let stream = TcpStream::connect(request.uri().authority().unwrap().as_str()).unwrap();
    stream.set_read_timeout(Some(TIMEOUT)).unwrap();
    match tungstenite::client(request, stream) {
        Ok((socket, _)) => Ok(socket),
        Err(tungstenite::HandshakeError::Failure(tungstenite::Error::Http(response))) => {
            Err(response.status().as_u16())
        }
        Err(error) => panic!("Unexpected handshake failure: {error}"),
    }
}

fn receive(server: &Server) -> Request {
    server
        .recv_timeout(TIMEOUT)
        .unwrap()
        .expect("missing upstream request")
}

fn header<'a>(request: &'a Request, name: &'static str) -> Option<&'a str> {
    request
        .headers()
        .iter()
        .find(|h| h.field.equiv(name))
        .map(|h| h.value.as_str())
}

fn accept(server: &Server, token: &str) -> Upstream {
    accept_request(receive(server), token)
}

fn accept_request(request: Request, token: &str) -> Upstream {
    assert_eq!(request.method(), &Method::Get);
    assert!(request.url().ends_with("/responses"));
    assert_eq!(
        header(&request, "authorization").unwrap(),
        format!("Bearer {token}")
    );
    assert!(header(&request, "x-openai-actor-authorization").is_none());
    assert_eq!(
        header(&request, "openai-beta"),
        Some("responses_websockets=2026-02-06")
    );
    let key = header(&request, "sec-websocket-key").unwrap();
    let accept = tungstenite::handshake::derive_accept_key(key.as_bytes());
    let response = Response::empty(101)
        .with_header(Header::from_bytes("Sec-WebSocket-Accept", accept).unwrap());
    let (tcp, buffered, _guard) = request.upgrade_tcp("websocket", response).unwrap();
    tcp.set_read_timeout(Some(TIMEOUT)).unwrap();
    tcp.set_write_timeout(Some(TIMEOUT)).unwrap();
    tcp.set_nodelay(true).unwrap();
    WebSocket::from_partially_read(MockStream { tcp, _guard }, buffered, Role::Server, None)
}

fn send(socket: &mut WebSocket<impl Read + Write>, body: Value) {
    socket.send(Message::Text(body.to_string().into())).unwrap();
}

fn assert_eof(tcp: &mut TcpStream) {
    tcp.set_read_timeout(Some(Duration::from_secs(8))).unwrap();
    match tcp.read(&mut [0; 1]) {
        Ok(0) => {}
        Err(error)
            if matches!(
                error.kind(),
                io::ErrorKind::ConnectionReset | io::ErrorKind::ConnectionAborted
            ) => {}
        result => panic!(
            "expected the proxy to close the socket without further messages, got {result:?}"
        ),
    }
}

fn read(socket: &mut WebSocket<impl Read + Write>) -> Value {
    let message = socket.read().unwrap();
    serde_json::from_str(message.to_text().unwrap()).unwrap()
}

fn create(previous: Option<&str>, input: Value) -> Value {
    json!({"type":"response.create","model": MODEL, "stream":true,"store":false,
        "previous_response_id":previous,"input":input})
}

fn question() -> Value {
    json!([{"type":"message","role":"user","content":[
        {"type":"input_image","image_url":"data:image/png;base64,AQID"},
        {"type":"input_text","text":"first question"}
    ]}])
}

fn follow_up() -> Value {
    json!([{"role":"user","content":[{"type":"input_text","text":"more"}]}])
}

fn events(n: usize, tool: bool) -> Vec<Value> {
    let id = format!("resp_{n}");
    let item = if tool {
        json!({"type":"function_call","name":"update_plan","call_id":"call_1","id":"fc_1",
            "arguments":json!({"plan":[{"step":"local","status":"in_progress"}]}).to_string()})
    } else {
        json!({"id":format!("msg_{n}"),"type":"message","role":"assistant",
            "content":[{"type":"output_text","text":"local-ok"}]})
    };
    vec![
        json!({"type":"response.created","response":{"id":id}}),
        json!({"type":"response.output_item.done","output_index":0,"item":item}),
        // Output is deliberately omitted, matching the CLI's response field exclusions.
        json!({"type":"response.completed","response":{"id":id,"status":"completed",
            "usage":{"input_tokens":8,"output_tokens":2,"total_tokens":10}}}),
    ]
}

fn finish(upstream: &mut Upstream, client: &mut Downstream, n: usize) {
    // Official quota inspection holds opening events until it sees content or a rejection.
    let reply = events(n, false);
    for event in &reply {
        send(upstream, event.clone());
    }
    for event in reply {
        assert_eq!(read(client), event);
    }
}

fn http_reply(mut request: Request, n: usize) -> Value {
    assert_eq!(request.method(), &Method::Post);
    assert!(header(&request, "upgrade").is_none());
    assert!(header(&request, "sec-websocket-key").is_none());
    assert!(header(&request, "openai-beta").is_none());
    let body: Value = serde_json::from_reader(request.as_reader()).unwrap();
    assert!(body.get("previous_response_id").is_none());
    assert!(body.get("type").is_none());
    assert_eq!(body["stream"], true);
    let data = events(n, false)
        .iter()
        .map(|event| format!("data: {event}\r\n\r\n"))
        .collect::<String>();
    request
        .respond(
            Response::from_string(data)
                .with_header(Header::from_bytes("Content-Type", "text/event-stream").unwrap()),
        )
        .unwrap();
    body
}

#[test]
fn switches_are_independent_reauthorize_live_connections_and_preserve_http() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let local = fixture.external_listener();
    let gui = &fixture.base_url;
    assert_eq!(connect(gui, "wrong").unwrap_err(), 403);
    assert!(connect(gui, GUI_TOKEN).is_ok());
    assert!(connect(&local, "external-key").is_ok());
    set(&fixture, Scope::AgentHub, false);
    set(&fixture, Scope::Local, false);
    assert_eq!(connect(gui, GUI_TOKEN).unwrap_err(), 426);
    assert_eq!(connect(&local, GUI_TOKEN).unwrap_err(), 426);
    set(&fixture, Scope::Local, true);
    let mut client = connect(&local, "external-key").unwrap();
    assert_eq!(connect(gui, GUI_TOKEN).unwrap_err(), 426);
    set(&fixture, Scope::AgentHub, true);
    assert!(connect(gui, GUI_TOKEN).is_ok());
    send(&mut client, create(None, question()));
    let mut socket = accept(&server, "sk-upstream");
    let first = read(&mut socket);
    assert_eq!(first["type"], "response.create");
    assert_eq!(first["input"], question());
    verify_active_request(&fixture);
    finish(&mut socket, &mut client, 1);
    send(&mut client, create(Some("resp_1"), follow_up()));
    let next = read(&mut socket);
    assert_eq!(next["input"], follow_up());
    assert_eq!(next["previous_response_id"], "resp_1");
    assert_protocols(&["WebSocket", "WebSocket"]);
    finish(&mut socket, &mut client, 2);
    set(&fixture, Scope::Local, false);
    assert_eq!(connect(&local, GUI_TOKEN).unwrap_err(), 426);
    assert!(connect(gui, GUI_TOKEN).is_ok());
    send(&mut client, create(Some("resp_2"), follow_up()));
    let fallback = http_reply(receive(&server), 3);
    assert_eq!(fallback["input"].as_array().unwrap().len(), 5);
    assert_eq!(fallback["input"][0], question()[0]);
    for event in events(3, false) {
        assert_eq!(read(&mut client), event);
    }
    assert_protocols(&["HTTP", "WebSocket", "WebSocket"]);
    verify_usage_and_revoke(&fixture, &mut client);
}

fn assert_protocols(expected: &[&str]) {
    let requests = proxy_session_request_view("fixture-thread", ProxyHistoryView::Summary).unwrap();
    let wire = serde_json::to_value(requests).unwrap();
    let protocols = wire
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["http"]["protocol"].as_str().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(protocols, expected);
}

fn verify_active_request(fixture: &GuiRuntimeFixture) {
    let app = fixture.app.handle();
    let start = Instant::now();
    for _ in 0..3 {
        let sessions = tauri::async_runtime::block_on(list_proxy_sessions(app.clone())).unwrap();
        assert!(sessions
            .iter()
            .any(|s| s.id == "fixture-thread" && s.active_requests == 1));
        assert_protocols(&["WebSocket"]);
        let settings = proxy_websockets(app.clone(), Scope::AgentHub);
        assert!(tauri::async_runtime::block_on(settings).unwrap());
        let idle = websocket_settings::agent_hub_websocket_idle_minutes(app.clone());
        assert_eq!(tauri::async_runtime::block_on(idle), Ok(5));
    }
    assert!(start.elapsed() < Duration::from_secs(5));
}

fn verify_usage_and_revoke(fixture: &GuiRuntimeFixture, client: &mut Downstream) {
    let app = fixture.app.handle();
    let paths = resolve_paths(app).unwrap();
    let entries = load_token_usage_summary_entries(app, 0).unwrap();
    assert_eq!(entries.len(), 3);
    assert!(entries.iter().all(|entry| entry.total_tokens == Some(10)));
    let mut state = read_state(&paths);
    state.local_proxy_lan_api_key = None;
    state.local_proxy_lan_api_keys_changed = true;
    write_state(&paths, &state).unwrap();
    send(client, create(Some("resp_3"), follow_up()));
    assert_eq!(read(client)["status"], 401);
}

#[test]
fn failed_upgrade_uses_sse_with_full_history_and_never_forwards_an_unknown_anchor() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let local = configure(&fixture);
    for url in [&fixture.base_url, &local] {
        let mut client = connect(url, GUI_TOKEN).unwrap();
        send(&mut client, create(Some("foreign"), follow_up()));
        assert_eq!(
            read(&mut client)["error"]["code"],
            "previous_response_not_found"
        );
        send(&mut client, create(None, question()));
        let handshake = receive(&server);
        assert_eq!(handshake.method(), &Method::Get);
        handshake.respond(Response::empty(405)).unwrap();
        assert_eq!(http_reply(receive(&server), 1)["input"], question());
        for event in events(1, false) {
            assert_eq!(read(&mut client), event);
        }
        send(&mut client, create(Some("resp_1"), follow_up()));
        let second = http_reply(receive(&server), 2);
        assert_eq!(second["input"][0], question()[0]);
        assert_eq!(second["input"][1]["role"], "assistant");
        assert_eq!(second["input"][2], follow_up()[0]);
        for event in events(2, false) {
            assert_eq!(read(&mut client), event);
        }
    }
    assert_protocols(&["HTTP", "HTTP", "HTTP", "HTTP"]);
}

#[test]
fn changing_target_or_reconnecting_rebuilds_then_resumes_incremental_input() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    configure(&fixture);
    let mut client = connect(&fixture.base_url, GUI_TOKEN).unwrap();
    send(&mut client, create(None, question()));
    let mut socket = accept(&server, "sk-upstream");
    assert_eq!(read(&mut socket)["input"], question());
    finish(&mut socket, &mut client, 1);
    let paths = resolve_paths(fixture.app.handle()).unwrap();
    let mut provider = providers::read_provider(&paths, "gui-runtime").unwrap();
    provider.api_key = "rotated".into();
    provider.model = "new-model".into();
    provider.models = vec![provider.model.clone()];
    provider.model_selection_controlled_by_codex = false;
    crate::storage::write_json_atomic(
        &paths.providers.join("gui-runtime.json"),
        &serde_json::to_value(provider).unwrap(),
    )
    .unwrap();
    send(&mut client, create(Some("resp_1"), follow_up()));
    let mut rotated = accept(&server, "rotated");
    let rebound = read(&mut rotated);
    assert_eq!(rebound["model"], "new-model");
    assert!(rebound.get("previous_response_id").is_none());
    assert_eq!(rebound["input"][0], question()[0]);
    finish(&mut rotated, &mut client, 2);
    send(&mut client, create(Some("resp_2"), follow_up()));
    assert_eq!(read(&mut rotated)["input"], follow_up());
    send(
        &mut rotated,
        json!({"type":"error","status":400,"error":{"code":"previous_response_not_found"}}),
    );
    let rebuilt = read(&mut rotated);
    assert!(rebuilt.get("previous_response_id").is_none());
    assert_eq!(rebuilt["input"][0], question()[0]);
    finish(&mut rotated, &mut client, 3);
    send(&mut client, create(Some("resp_3"), follow_up()));
    assert_eq!(read(&mut rotated)["input"], follow_up());
    drop(rotated);
    assert_eq!(read(&mut client)["error"]["code"], "upstream_disconnected");
    assert!(server
        .recv_timeout(Duration::from_millis(350))
        .unwrap()
        .is_none());
}

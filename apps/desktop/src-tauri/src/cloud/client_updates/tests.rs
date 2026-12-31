use super::*;
use crate::cloud::credential_tests::Fixture;

fn fixture() -> Fixture {
    let fixture = Fixture::new();
    let app = fixture.app.handle();
    app.manage(web::WebEventState::default());
    app.manage(Updates::new(mpsc::sync_channel(1).0));
    fixture
}

#[test]
fn replay_is_bounded_per_topic_and_cleared_even_when_the_same_owner_logs_in_again() {
    let fixture = fixture();
    let app = fixture.app.handle();
    let old = Session::capture(app).unwrap();
    old.publish(app, "reset", Value::Null);
    old.publish(app, "unavailable", Value::Null);
    old.publish(app, "unavailable", Value::Null);
    let value = json!({"api":"operational","cli":"unknown","token":"omitted"});
    old.apply(app, "codex-status", value.clone()).unwrap();
    old.apply(app, "codex-status", value.clone()).unwrap();
    let replay = || tauri::async_runtime::block_on(get_cloud_client_updates(app.clone())).unwrap();
    let previous = replay();
    assert_eq!(previous.len(), 3);
    assert_eq!(previous[2].sequence, 4);
    assert_eq!(previous[2].user_id.as_deref(), Some("first"));
    assert!(previous[2].data.get("token").is_none());
    fixture.login("first");
    old.apply(app, "codex-status", value).unwrap();
    assert!(replay().is_empty());
    let current = Session::capture(app).unwrap();
    current.publish(app, "reset", Value::Null);
    assert_eq!(replay()[0].sequence, 6);
}

#[test]
fn replacement_login_without_owner_and_server_changes_retire_private_topics_and_replay() {
    let fixture = fixture();
    let app = fixture.app.handle();
    let previous = Session::capture(app).unwrap();
    let mailbox = json!({"counts":{"account":3},"versions":{},"refreshSeconds":10});
    previous.apply(app, "mailbox", mailbox.clone()).unwrap();
    assert!(cached::<Value, _>(app, "mailbox").is_some());
    let (_, ticket) = authentication_session::begin_login(app).unwrap();
    let mut tokens = credential_tests::tokens("other");
    tokens.user = None;
    authentication_session::commit_login(app, &ticket, tokens).unwrap();
    let anonymous = Session::capture(app).unwrap();
    assert!(anonymous.user.is_none());
    assert!(anonymous.settings.cloud_user_email.is_none());
    assert!(anonymous.apply(app, "mailbox", mailbox.clone()).is_err());
    previous.apply(app, "mailbox", mailbox.clone()).unwrap();
    assert!(cached::<Value, _>(app, "mailbox").is_none());
    fixture.login("other");
    let other = Session::capture(app).unwrap();
    other.apply(app, "mailbox", mailbox.clone()).unwrap();
    set_cloud_base_url_blocking(app, "https://other.example.test".into()).unwrap();
    other.apply(app, "mailbox", mailbox).unwrap();
    let current = Session::capture(app).unwrap();
    assert_eq!(current.base, "https://other.example.test");
    assert!(current.user.is_none());
    assert!(cached::<Value, _>(app, "mailbox").is_none());
}

use crate::cloud::credential_tests::{respond, rotated_tokens};
use tungstenite::{
    handshake::derive_accept_key,
    protocol::{frame::coding::CloseCode, CloseFrame, Role},
    Message, WebSocket,
};

struct Live {
    fixture: Fixture,
    worker: Option<std::thread::JoinHandle<()>>,
}

impl Live {
    fn new() -> Self {
        let fixture = Fixture::new();
        let app = fixture.app.handle().clone();
        app.manage(web::WebEventState::default());
        let (send, rx) = mpsc::sync_channel(1);
        app.manage(Updates::new(send));
        let worker = std::thread::spawn(move || socket::run(&app, rx));
        Self {
            fixture,
            worker: Some(worker),
        }
    }

    fn connect(&self) -> Peer {
        let request = self.fixture.recv("/api/v1/client-updates");
        let header = |name: &'static str| {
            request
                .headers()
                .iter()
                .find(|header| header.field.equiv(name))
                .map(|header| header.value.as_str())
        };
        assert!(header("Origin").is_none());
        assert!(header("Authorization").is_none());
        let accept = derive_accept_key(header("Sec-WebSocket-Key").unwrap().as_bytes());
        let response = tiny_http::Response::empty(101)
            .with_header(tiny_http::Header::from_bytes("Sec-WebSocket-Accept", accept).unwrap());
        let (tcp, buffered, guard) = request.upgrade_tcp("websocket", response).unwrap();
        tcp.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        Peer {
            socket: WebSocket::from_partially_read(tcp, buffered, Role::Server, None),
            _guard: guard,
        }
    }
}

impl Drop for Live {
    fn drop(&mut self) {
        stop_client_updates(self.fixture.app.handle());
        if let Some(worker) = self.worker.take() {
            worker.join().unwrap();
        }
    }
}

struct Peer {
    socket: WebSocket<std::net::TcpStream>,
    _guard: Box<dyn tiny_http::ReadWrite + Send>,
}

#[test]
fn device_screen_watch_is_shared_and_ends_when_the_last_hosted_connection_is_gone() {
    let live = Live {
        fixture: fixture(),
        worker: None,
    };
    let app = live.fixture.app.handle();
    let first = web::HostedConnection::register(app).unwrap();
    let second = web::HostedConnection::register(app).unwrap();
    let device = Uuid::new_v4().to_string();
    let watch = |id| {
        tauri::async_runtime::block_on(subscribe_screen_power(
            app.clone(),
            Some(device.clone()),
            "menu".to_owned(),
            Some(id),
        ))
    };
    assert!(watch(Uuid::new_v4()).is_err());
    watch(first.id).unwrap();
    let mut peer = live.connect();
    let message = peer.read();
    assert_eq!(message["topics"], json!(["screen-power"]));
    assert_eq!(message["deviceId"], device);
    peer.send(json!({"type":"ready","topics":["screen-power"]}));
    peer.send(
        json!({"type":"snapshot","topic":"screen-power","data":{"state":"on","secret":"private"}}),
    );
    peer.barrier();
    let reading = || cached::<Value, _>(app, "screen-power").unwrap();
    assert_eq!(reading(), json!({"deviceId":device,"reading":"on"}));
    watch(second.id).unwrap();
    drop(first);
    peer.send(json!({"type":"error","topic":"screen-power","code":"device_offline"}));
    peer.barrier();
    assert_eq!(reading()["reading"], "client.deviceScreen.openComputerApp");
    drop(second);
    assert!(peer.socket.read().is_err());
    assert!(live.fixture.server.try_recv().unwrap().is_none());
}

#[test]
fn a_legacy_device_screen_menu_reads_once() {
    let live = Live {
        fixture: fixture(),
        worker: None,
    };
    let app = live.fixture.app.handle();
    let device = Uuid::new_v4().to_string();
    tauri::async_runtime::block_on(subscribe_screen_power(
        app.clone(),
        Some(device.clone()),
        "menu".into(),
        None,
    ))
    .unwrap();
    respond(live.fixture.recv("/api/v1/client-updates"), 404, json!({}));
    respond(
        live.fixture
            .recv(&format!("/devices/{device}/screen-power")),
        200,
        json!({"state":"off"}),
    );
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    while cached::<Value, _>(app, "screen-power").is_none() {
        assert!(std::time::Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(
        cached::<Value, _>(app, "screen-power").unwrap()["reading"],
        "off"
    );
    tauri::async_runtime::block_on(subscribe_screen_power(
        app.clone(),
        None,
        "menu".into(),
        None,
    ))
    .unwrap();
    assert!(live.fixture.server.try_recv().unwrap().is_none());
}

#[test]
fn port_mapping_documents_validate_every_device_and_omit_unrecognized_metadata() {
    let fixture = fixture();
    let app = fixture.app.handle();
    let session = Session::capture(app).unwrap();
    let mut data = json!({"devices":{"pc-1":{"revision":1,"mappings":[{
        "id":"map-1","remoteHost":"127.0.0.1","remotePort":80,"localPort":8080
    }],"supportsLocalDomain":true,"supportsLinkProtocol":true}},"token":"discard"});
    session.apply(app, "port-mappings", data.clone()).unwrap();
    let value = cached::<Value, _>(app, "port-mappings").unwrap();
    assert!(value.get("token").is_none());
    assert_eq!(value["devices"]["pc-1"]["mappings"][0]["remotePort"], 80);
    data["devices"]["pc-1"]["mappings"][0]["remoteHost"] = "not-an-address".into();
    assert!(session.apply(app, "port-mappings", data).is_err());
    assert_eq!(cached::<Value, _>(app, "port-mappings").unwrap(), value);
}

impl Peer {
    fn read(&mut self) -> Value {
        let message = self.socket.read().unwrap();
        serde_json::from_str(message.to_text().unwrap()).unwrap()
    }

    fn send(&mut self, body: Value) {
        self.socket
            .send(Message::Text(body.to_string().into()))
            .unwrap();
    }

    fn barrier(&mut self) {
        self.send(json!({"type":"ping"}));
        assert_eq!(self.read(), json!({"type":"pong"}));
    }
}

#[test]
fn socket_keeps_credentials_out_of_replay_and_resubscribes_with_rotated_tokens() {
    let live = Live::new();
    let app = live.fixture.app.handle();
    let mut peer = live.connect();
    let request = peer.read();
    assert_eq!(request["type"], "subscribe");
    assert_eq!(request["accessToken"], "access-first");
    assert!(request["topics"]
        .as_array()
        .unwrap()
        .contains(&json!("accounts")));
    assert_eq!(
        request["deviceId"],
        live.fixture.credentials().device_id.unwrap()
    );
    peer.send(json!({"type":"ready","topics":["devices","accounts","mailbox"]}));
    peer.barrier();
    assert!(!account_updates_active(app));
    peer.send(json!({"type":"snapshot","topic":"accounts","data":{"accounts":[],"auth":"secret"}}));
    peer.send(json!({"type":"snapshot","topic":"mailbox","data":{
        "counts":{"inbox":3},"versions":{"inbox":"123"},"refreshSeconds":10,"password":"secret"
    }}));
    peer.barrier();
    assert!(account_updates_active(app));
    let replay = tauri::async_runtime::block_on(get_cloud_client_updates(app.clone())).unwrap();
    assert_eq!(replay.len(), 2);
    assert_eq!(replay[1].data["counts"]["inbox"], 3);
    assert!(!serde_json::to_string(&replay).unwrap().contains("secret"));
    peer.socket
        .close(Some(CloseFrame {
            code: CloseCode::Library(4001),
            reason: "".into(),
        }))
        .unwrap();
    respond(live.fixture.recv("/auth/refresh"), 200, rotated_tokens());
    let mut next = live.connect();
    assert_eq!(next.read()["accessToken"], "access-rotated");
    next.send(json!({"type":"ready","topics":["devices"]}));
    next.barrier();
    assert!(!account_updates_active(app));
}

#[test]
fn only_a_valid_accounts_snapshot_retires_failed_legacy_downloads() {
    use crate::cloud::account_auth_sync::{schedule, Signal};
    let live = Live::new();
    let app = live.fixture.app.handle();
    let login = HookSession::capture(&live.fixture.credentials()).unwrap();
    let mut peer = live.connect();
    peer.read();
    let first = schedule(app, &login, Signal::Rotated(vec!["account".into()])).unwrap();
    respond(live.fixture.recv("/sync/accounts"), 503, json!({}));
    tauri::async_runtime::block_on(first).unwrap();
    peer.send(json!({"type":"ready","topics":["accounts"]}));
    peer.send(json!({"type":"snapshot","topic":"accounts","data":{"accounts":false}}));
    peer.barrier();
    assert!(!account_updates_active(app));
    let retry = schedule(app, &login, Signal::Authenticated).unwrap();
    let pending = live.fixture.recv("/sync/accounts");
    peer.send(json!({"type":"snapshot","topic":"accounts","data":{"accounts":[]}}));
    peer.barrier();
    assert!(account_updates_active(app));
    assert!(schedule(app, &login, Signal::Rotated(vec!["ignored".into()])).is_none());
    peer.send(json!({"type":"error","topic":"accounts","code":"unknown_topic"}));
    peer.barrier();
    assert!(!account_updates_active(app));
    respond(pending, 503, json!({}));
    tauri::async_runtime::block_on(retry).unwrap();
    assert!(schedule(app, &login, Signal::Authenticated).is_none());
}

#[test]
fn logout_interrupts_the_connection_and_the_next_subscription_has_no_private_topics() {
    let live = Live::new();
    let app = live.fixture.app.handle();
    let mut peer = live.connect();
    assert_eq!(peer.read()["accessToken"], "access-first");
    authentication_session::logout_local(app).unwrap();
    let mut anonymous = live.connect();
    let request = anonymous.read();
    assert!(request.get("accessToken").is_none());
    assert!(request.get("deviceId").is_none());
    assert_eq!(request["topics"], json!(payload::PUBLIC));
    anonymous.send(json!({"type":"ready","topics":["codex-status"]}));
    anonymous.send(json!({"type":"snapshot","topic":"codex-status","data":{
        "api":"operational","cli":"disrupted"
    }}));
    anonymous.barrier();
    let replay = tauri::async_runtime::block_on(get_cloud_client_updates(app.clone())).unwrap();
    assert!(replay.iter().all(|update| update.user_id.is_none()));
    assert_eq!(replay.last().unwrap().topic, "codex-status");
}

#[test]
fn only_an_unsupported_endpoint_enables_legacy_bootstrap_once() {
    let live = Live::new();
    let app = live.fixture.app.handle();
    let replay = || tauri::async_runtime::block_on(get_cloud_client_updates(app.clone())).unwrap();
    respond(live.fixture.recv("/api/v1/client-updates"), 503, json!({}));
    let request = live.fixture.recv("/api/v1/client-updates");
    assert_eq!(replay().len(), 1);
    respond(request, 404, json!({}));
    let request = live.fixture.recv("/api/v1/client-updates");
    assert_eq!(replay().last().unwrap().topic, "unavailable");
    respond(request, 404, json!({}));
}

#[test]
fn only_an_explicitly_unknown_mapping_topic_enables_scoped_bootstrap() {
    let live = Live::new();
    let app = live.fixture.app.handle();
    let replay = || tauri::async_runtime::block_on(get_cloud_client_updates(app.clone())).unwrap();
    let error = |code: &str| json!({"type":"error","topic":"port-mappings","code":code});
    let mut peer = live.connect();
    peer.read();
    peer.send(error("unknown_topic"));
    peer.send(json!({"type":"ready","topics":["devices"]}));
    for code in ["unauthorized", "forbidden", "unavailable"] {
        peer.send(error(code));
    }
    peer.barrier();
    assert!(cached::<Value, _>(app, "port-mappings").is_none());
    peer.send(error("unknown_topic"));
    peer.barrier();
    let first = replay().pop().unwrap();
    assert_eq!(first.topic, "port-mappings");
    assert!(first.data.is_null());
    peer.send(error("unknown_topic"));
    peer.barrier();
    assert_eq!(replay().last().unwrap().sequence, first.sequence);
    assert!(cached::<Value, _>(app, "unavailable").is_none());
    drop(peer);
    let mut next = live.connect();
    next.read();
    next.send(json!({"type":"ready","topics":["devices","port-mappings"]}));
    next.send(json!({"type":"snapshot","topic":"port-mappings","data":{"devices":{}}}));
    next.send(error("unknown_topic"));
    next.barrier();
    assert_eq!(replay().last().unwrap().data, json!({"devices":{}}));
}

#[test]
fn malformed_and_private_payloads_never_enter_public_replay() {
    let fixture = fixture();
    let app = fixture.app.handle();
    authentication_session::logout_local(app).unwrap();
    let session = Session::capture(app).unwrap();
    for (topic, value) in [
        (
            "title-settings",
            json!({"model":"bad model","effort":"low"}),
        ),
        ("token-cost-presets", json!({"models":[]})),
        ("devices", json!({"devices":[]})),
        ("accounts", json!({"accounts":[]})),
        ("malicious", json!({"token":"secret"})),
        ("releases", json!({"desktop":"arbitrary-url"})),
        (
            "update-sharing",
            json!({"scope":"everyone","uploadKibPerSecond":1,
            "unmeteredOnly":false,"prepareAndroid":true}),
        ),
    ] {
        assert!(session.apply(app, topic, value).is_err());
    }
    assert!(
        tauri::async_runtime::block_on(get_cloud_client_updates(app.clone()))
            .unwrap()
            .is_empty()
    );
}

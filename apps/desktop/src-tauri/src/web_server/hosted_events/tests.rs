use super::*;
use crate::codex_gui::web;
use serde_json::{json, Value};
use std::{net::TcpStream, time::Duration};
use tauri::Manager;
use tungstenite::{client::IntoClientRequest, Message, WebSocket};

fn security() -> WebRequestSecurity {
    WebRequestSecurity {
        public_origin: None,
        lan_api_key: Some(Arc::from("test-key")),
    }
}

#[test]
fn browser_handshake_requires_one_origin_and_preserves_proxy_authentication() {
    let local = || tiny_http::TestRequest::new().with_header(header("Host", "127.0.0.1:9999"));
    let origin = || header("Origin", "http://127.0.0.1:9999");
    let security = security();
    assert_eq!(access(&local().into(), &security), Err(StatusCode(403)));
    let other = local()
        .with_header(header("Origin", "http://wrong.example"))
        .into();
    assert_eq!(access(&other, &security), Err(StatusCode(403)));
    let duplicate = local().with_header(origin()).with_header(origin()).into();
    assert_eq!(access(&duplicate, &security), Err(StatusCode(403)));
    let forwarded = local()
        .with_header(origin())
        .with_header(header("Forwarded", "for=127.0.0.1"))
        .into();
    assert_eq!(
        access(&forwarded, &security).unwrap().as_deref(),
        Some("test-key")
    );
}

struct Host {
    app: tauri::App<tauri::test::MockRuntime>,
    server: ServerLifetime,
    http: tiny_http::Server,
}

impl Host {
    fn new() -> Self {
        let app = tauri::test::mock_app();
        app.manage(web::WebEventState::default());
        Self {
            app,
            server: ServerLifetime::default(),
            http: tiny_http::Server::http("127.0.0.1:0").unwrap(),
        }
    }

    fn connect(&self) -> WebSocket<TcpStream> {
        let address = self.http.server_addr().to_string();
        let mut request = format!("ws://{address}{PATH}")
            .into_client_request()
            .unwrap();
        request
            .headers_mut()
            .insert("Origin", format!("http://{address}").parse().unwrap());
        request
            .headers_mut()
            .insert("X-Forwarded-Proto", "http".parse().unwrap());
        let client = std::thread::spawn(move || {
            let tcp = TcpStream::connect(address).unwrap();
            tcp.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
            tungstenite::client(request, tcp).unwrap().0
        });
        let request = self
            .http
            .recv_timeout(Duration::from_secs(5))
            .unwrap()
            .unwrap();
        self.server
            .clone()
            .accept(self.app.handle().clone(), request, &security());
        client.join().unwrap()
    }
}

impl Drop for Host {
    fn drop(&mut self) {
        self.server.shutdown();
    }
}

fn send(socket: &mut WebSocket<TcpStream>, data: Value) {
    socket.send(Message::Text(data.to_string().into())).unwrap();
}

fn read(socket: &mut WebSocket<TcpStream>) -> Value {
    let message = socket.read().unwrap();
    serde_json::from_str(message.to_text().unwrap()).unwrap()
}

#[test]
fn gui_pushes_without_polling_and_resumes_after_an_acknowledged_cursor() {
    let host = Host::new();
    let mut socket = host.connect();
    let mut request =
        json!({"type":"subscribe", "channel":"gui", "viewedThreads":[], "accessKey":"test-key"});
    send(&mut socket, request.clone());
    let ready = read(&mut socket);
    assert_eq!(ready["type"], "ready");
    assert!(ready["connectionId"].is_string());
    let initial = read(&mut socket);
    assert_eq!(initial["type"], "batch");
    assert_eq!(initial["data"]["events"], json!([]));
    web::publish(host.app.handle(), "example", "first");
    let first = read(&mut socket);
    assert_eq!(first["data"]["events"][0]["payload"], "first");
    request["cursor"] = initial["data"]["cursor"].clone();
    request["viewedThreads"] = json!(["another-thread"]);
    send(&mut socket, request.clone());
    web::publish(host.app.handle(), "example", "second");
    assert_eq!(read(&mut socket)["data"]["events"][0]["payload"], "second");
    drop(socket);
    let mut socket = host.connect();
    request["cursor"] = first["data"]["cursor"].clone();
    send(&mut socket, request);
    assert_eq!(read(&mut socket)["type"], "ready");
    assert_eq!(
        read(&mut socket)["data"]["events"],
        json!([{"name":"example","payload":"second"}])
    );
    host.server.shutdown();
    assert!(socket.read().is_err());
}

#[test]
fn invalid_key_gets_4001_before_any_events() {
    let host = Host::new();
    let mut socket = host.connect();
    send(
        &mut socket,
        json!({"type":"subscribe", "channel":"gui", "accessKey":"wrong"}),
    );
    let Message::Close(Some(close)) = socket.read().unwrap() else {
        panic!("expected close")
    };
    assert_eq!(u16::from(close.code), 4001);
}

#[test]
fn private_samples_stay_on_the_owning_socket_and_do_not_enter_replay() {
    let host = Host::new();
    let app = host.app.handle();
    let mut first = host.connect();
    let mut other = host.connect();
    let request = json!({"type":"subscribe","channel":"gui","accessKey":"test-key"});
    send(&mut first, request.clone());
    send(&mut other, request);
    let ready = read(&mut first);
    let id = ready["connectionId"].as_str().unwrap();
    let observer = web::observer(app, Some(id)).unwrap();
    assert!(web::observer(app, Some("invalid")).is_err());
    assert_ne!(read(&mut other)["connectionId"], id);
    assert_eq!(read(&mut first)["type"], "batch");
    assert_eq!(read(&mut other)["type"], "batch");
    observer
        .send(
            app,
            "gui-tool-updated",
            json!({"watchId":"a","data":"private"}),
        )
        .unwrap();
    let update = read(&mut first);
    assert_eq!(update["type"], "event");
    assert_eq!(update["payload"]["data"], "private");
    web::publish(app, "shared", "public");
    let shared = read(&mut other);
    assert_eq!(
        shared["data"]["events"],
        json!([{"name":"shared","payload":"public"}])
    );
    drop(first);
    tauri::async_runtime::block_on(async {
        tokio::time::timeout(Duration::from_secs(5), observer.cancelled())
            .await
            .unwrap();
    });
    assert!(web::observer(app, Some(id)).is_err());
    assert!(observer.send(app, "gui-tool-updated", json!(null)).is_err());
}

#[test]
fn channel_tokens_are_required_even_after_host_login() {
    let host = Host::new();
    let mut socket = host.connect();
    send(
        &mut socket,
        json!({
            "type":"subscribe", "channel":"streams", "accessKey":"test-key",
            "streams":[{"id":"unknown", "token":"other", "cursor":0}]
        }),
    );
    assert_eq!(read(&mut socket)["type"], "ready");
    let reply = read(&mut socket);
    assert_eq!(reply["data"][0]["id"], "unknown");
    assert!(reply["data"][0]["error"].is_string());
}

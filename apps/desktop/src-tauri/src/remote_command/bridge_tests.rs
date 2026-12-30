use super::*;
use std::{fs, thread};

#[test]
fn loopback_requires_enabled_home_credentials_and_rejects_browser_requests() {
    let root = std::env::temp_dir().join(format!("csw-remote-bridge-{}", uuid::Uuid::new_v4()));
    let record = state::Record {
        home: root.join("home"),
        token: "test-token".into(),
        enabled: true,
    };
    state::save(&root, &record).unwrap();
    let id = state::home_id(&record.home);
    let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
    let address = format!("http://{}/", server.server_addr());
    let test_root = root.clone();
    let worker = thread::spawn(move || {
        for _ in 0..4 {
            let mut request = server
                .recv_timeout(Duration::from_secs(5))
                .unwrap()
                .unwrap();
            let result = authorize(&test_root, &mut request).map(|access| {
                assert!(matches!(access.operation, ToolRequest::List));
                json!({"accepted":true})
            });
            respond(request, result);
        }
    });
    let client = reqwest::blocking::Client::builder()
        .no_proxy()
        .build()
        .unwrap();
    let request = || {
        client
            .post(&address)
            .header("X-Csw-Home", &id)
            .json(&ToolRequest::List)
    };
    let missing: Value = request().send().unwrap().json().unwrap();
    assert!(missing["error"].is_string());
    let wrong: Value = request()
        .header("Authorization", "wrong-token")
        .send()
        .unwrap()
        .json()
        .unwrap();
    assert!(wrong["error"].is_string());
    let browser: Value = request()
        .header("Authorization", &record.token)
        .header("Origin", "https://untrusted.example")
        .send()
        .unwrap()
        .json()
        .unwrap();
    assert!(browser["error"].is_string());
    let accepted: Value = request()
        .header("Authorization", &record.token)
        .send()
        .unwrap()
        .json()
        .unwrap();
    assert_eq!(accepted["result"]["accepted"], true);
    worker.join().unwrap();
    let disabled = state::Record {
        enabled: false,
        ..record
    };
    state::save(&root, &disabled).unwrap();
    assert!(matches!(
        call(&root, &id, &disabled.token, &ToolRequest::List),
        Err(RemoteError::Disabled)
    ));
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn project_route_requires_a_bounded_native_post_and_keeps_the_legacy_route_separate() {
    assert_eq!(super::super::project::ROUTE, "/api/v1/agent-project");
    check_native_route(super::super::project::ROUTE);
}

#[test]
fn cua_requires_a_bounded_native_post_and_keeps_the_legacy_route_separate() {
    assert_eq!(cua::ROUTE, "/api/v1/remote-cua");
    check_native_route(cua::ROUTE);
}

fn check_native_route(route: &'static str) {
    let folder = tempfile::tempdir().unwrap();
    let root = folder.path();
    let record = state::Record {
        home: root.join("home"),
        token: "test-token".into(),
        enabled: true,
    };
    state::save(root, &record).unwrap();
    let id = state::home_id(&record.home);
    let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
    state::write(
        &root.join("endpoint.json"),
        &json!({"port":server.server_addr().to_ip().unwrap().port()}),
    )
    .unwrap();
    let address = format!("http://{}{route}", server.server_addr());
    thread::scope(|scope| {
        scope.spawn(|| {
            for _ in 0..7 {
                let mut request = server
                    .recv_timeout(Duration::from_secs(5))
                    .unwrap()
                    .unwrap();
                assert_eq!(request.url(), route);
                assert!(authorize(root, &mut request).is_err());
                let received = authenticated_body(root, &mut request, 32)
                    .map(|(_, _, body)| json!({"size":body.len()}));
                respond(request, received);
            }
        });
        let client = reqwest::blocking::Client::builder()
            .no_proxy()
            .build()
            .unwrap();
        let request = || {
            client
                .post(&address)
                .header("X-Csw-Home", &id)
                .header("Authorization", &record.token)
        };
        for invalid in [
            client.post(&address).body("{}"),
            client
                .post(&address)
                .header("X-Csw-Home", &id)
                .header("Authorization", "wrong")
                .body("{}"),
            client
                .get(&address)
                .header("X-Csw-Home", &id)
                .header("Authorization", &record.token),
            request()
                .header("Origin", "https://page.invalid")
                .body("{}"),
            request().body("x".repeat(33)),
            request().body(reqwest::blocking::Body::new(std::io::Cursor::new(b"{}"))),
        ] {
            let reply: Value = invalid.send().unwrap().json().unwrap();
            assert!(reply["error"].is_string());
        }
        let reply = post(root, (&id, &record.token), route, &json!({})).unwrap();
        assert_eq!(reply["result"]["size"], 2);
    });
}

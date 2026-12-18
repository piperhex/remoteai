use super::*;
use std::{process::Command, thread};
use tiny_http::{Header, Response, Server, StatusCode};

const CHILD_MARKER: &str = "CSW_PROXY_FORWARDING_FIXTURE";
const TEST_NAME: &str = concat!(
    "local_proxy::upstream_transport::proxy_tests::",
    "forwarding_uses_environment_proxy_and_bypasses_it_after_redirect"
);

#[test]
fn forwarding_uses_environment_proxy_and_bypasses_it_after_redirect() {
    if std::env::var_os(CHILD_MARKER).is_some() {
        let builder = reqwest::blocking::Client::new()
            .get("http://destination.invalid/v1/responses?test=1")
            .bearer_auth("fixture-credential");
        let request = Request::prepare(builder).unwrap();
        assert_eq!(request.send().unwrap().bytes().unwrap(), b"forwarded");
        return;
    }
    let proxy = Server::http("127.0.0.1:0").unwrap();
    let direct = Server::http("127.0.0.1:0").unwrap();
    let proxy_url = format!("http://{}", proxy.server_addr());
    let worker = thread::spawn(move || serve_redirect(proxy, direct));
    // Child-local environment settings exercise the production path without racing other tests.
    let output = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", TEST_NAME, "--nocapture"])
        .env(CHILD_MARKER, "1")
        .env("HTTP_PROXY", &proxy_url)
        .env("http_proxy", &proxy_url)
        .env("NO_PROXY", "")
        .env("no_proxy", "")
        .env_remove("REQUEST_METHOD")
        .output()
        .unwrap();
    worker.join().unwrap();
    assert!(
        output.status.success(),
        "{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
}

fn serve_redirect(proxy: Server, direct: Server) {
    let timeout = Duration::from_secs(10);
    let first = proxy
        .recv_timeout(timeout)
        .unwrap()
        .expect("proxy must receive the request");
    assert!(first.url().ends_with("/v1/responses?test=1"));
    assert!(first
        .headers()
        .iter()
        .any(|header| header.field.equiv("Authorization")));
    first
        .respond(
            Response::empty(StatusCode(302)).with_header(
                Header::from_bytes("Location", format!("http://{}/final", direct.server_addr()))
                    .unwrap(),
            ),
        )
        .unwrap();
    let redirected = direct
        .recv_timeout(timeout)
        .unwrap()
        .expect("loopback must connect directly");
    assert_eq!(redirected.url(), "/final");
    assert!(!redirected
        .headers()
        .iter()
        .any(|header| header.field.equiv("Authorization")));
    redirected
        .respond(Response::from_string("forwarded"))
        .unwrap();
}

#[test]
fn same_destination_follows_live_proxy_changes_and_reuses_each_route() {
    // Keep process-wide proxy changes isolated from all other requests in the suite.
    if std::env::var_os(CHILD_MARKER).is_none() {
        let name = concat!(
            "local_proxy::upstream_transport::proxy_tests::",
            "same_destination_follows_live_proxy_changes_and_reuses_each_route"
        );
        let output = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", name, "--nocapture"])
            .env(CHILD_MARKER, "1")
            .output()
            .unwrap();
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(
            output.status.success() && stdout.contains("1 passed"),
            "{stdout}\n{}",
            String::from_utf8_lossy(&output.stderr)
        );
        return;
    }
    let first = Server::http("127.0.0.1:0").unwrap();
    let second = Server::http("127.0.0.1:0").unwrap();
    let port = |server: &Server| server.server_addr().to_ip().unwrap().port();
    let ports = [port(&first), port(&second)];
    let workers = [first, second].map(|server| thread::spawn(move || serve_pair(server)));
    let client = crate::local_proxy::http_client().unwrap();
    let request = Request::prepare(client.get("http://destination.invalid/v1/responses")).unwrap();
    for port in ports.into_iter().cycle().take(4) {
        crate::system_proxy::configure(&crate::models::NetworkProxySettings {
            enabled: true,
            proxy_url: "http://127.0.0.1".into(),
            proxy_port: Some(port),
        })
        .unwrap();
        assert_eq!(
            request.send().unwrap().bytes().unwrap(),
            port.to_string().as_bytes()
        );
    }
    for worker in workers {
        worker.join().unwrap();
    }
}

fn serve_pair(server: Server) {
    let port = server.server_addr().to_ip().unwrap().port();
    let mut peers = Vec::new();
    for _ in 0..2 {
        let request = server
            .recv_timeout(Duration::from_secs(5))
            .unwrap()
            .unwrap();
        peers.push(*request.remote_addr().unwrap());
        request
            .respond(Response::from_string(port.to_string()))
            .unwrap();
    }
    assert_eq!(peers[0], peers[1]);
}

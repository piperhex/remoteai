//! Run a real app-server against the external listener with a local model catalog.
use super::*;
use std::{path::Path, process::Command};

impl Fixture {
    fn run_cli(&self, scenario: &str, requests: impl FnOnce() + Send) {
        let driver = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../scripts/fixtures/proxy-predictions-cli.mjs");
        thread::scope(|scope| {
            let upstream = scope.spawn(requests);
            let result = Command::new("node")
                .arg(driver)
                .arg(&self.paths.codex_home)
                .args([scenario, &self.base])
                .output()
                .unwrap();
            assert!(
                result.status.success(),
                "{scenario}: {}",
                String::from_utf8_lossy(&result.stderr)
            );
            upstream.join().unwrap();
        });
        self.assert_idle();
    }
}

#[test]
#[ignore = "requires CODEX_GUI_TEST_CLI pointing to an official Codex CLI and Node.js"]
fn installed_cli_resumes_and_samples_official_threads_and_switches_provider() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let f = Fixture::new();
    f.native();
    f.run_cli("first", || {
        let mut socket = accept(&f.official, ACTIVE);
        assert!(read(&mut socket)["input"]
            .to_string()
            .contains("Ordinary local turn"));
        complete(&mut socket, 1, "First reply");
        sample(&f.official, 2);
    });
    f.switch_provider();
    f.run_cli("provider", || {
        let mut socket = accept(&f.provider, "sk-upstream");
        assert!(read(&mut socket)["input"]
            .to_string()
            .contains("Third party turn"));
        complete(&mut socket, 3, "Provider reply");
    });
    f.native();
    f.run_cli("return", || sample(&f.official, 4));
}

fn sample(server: &Server, n: usize) {
    let mut socket = accept(server, ACTIVE);
    let body = read(&mut socket);
    assert!(body["client_metadata"]
        .to_string()
        .contains("composer_predictions"));
    assert!(body["input"].to_string().contains("Suggest a next message"));
    complete(&mut socket, n, r#"{"suggestion":"Run the next test"}"#);
}

#[test]
#[ignore = "requires CODEX_GUI_TEST_CLI pointing to an official Codex CLI and Node.js"]
fn installed_cli_falls_back_to_http_for_official_turn_and_sample() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let f = Fixture::new();
    f.native();
    set(&f.gui, Scope::Local, false);
    f.run_cli("first", || {
        for (index, prompt, text) in [
            (1, "Ordinary local turn", "HTTP reply"),
            (
                2,
                "Suggest a next message",
                r#"{"suggestion":"Run the next test"}"#,
            ),
        ] {
            let mut request = receive(&f.official);
            assert_eq!(request.method(), &Method::Post);
            assert_eq!(request.url(), "/responses");
            assert_eq!(
                header(&request, "authorization"),
                Some(format!("Bearer {ACTIVE}").as_str())
            );
            let body: Value =
                serde_json::from_slice(&read_test_upstream_body(&mut request)).unwrap();
            assert!(body["input"].to_string().contains(prompt));
            let mut reply = events(index, false);
            reply[1]["item"]["content"][0]["text"] = json!(text);
            let data = reply
                .iter()
                .map(|event| format!("data: {event}\r\n\r\n"))
                .collect::<String>();
            let event_stream = Header::from_bytes("Content-Type", "text/event-stream").unwrap();
            request
                .respond(Response::from_string(data).with_header(event_stream))
                .unwrap();
        }
    });
}

fn complete(socket: &mut Upstream, n: usize, text: &str) {
    let mut reply = events(n, false);
    reply[1]["item"]["content"][0]["text"] = json!(text);
    for event in reply {
        send(socket, event);
    }
}

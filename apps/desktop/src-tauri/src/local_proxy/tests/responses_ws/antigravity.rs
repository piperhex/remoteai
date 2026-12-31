//! Exercise a real GUI listener and an isolated managed login over both client transports.
use super::*;
use crate::antigravity_accounts::tests::{save_test_login, TEST_ENDPOINT};
use crate::codex_gui::account_selection::{self, GuiAccountSelection};

mod compatibility;
mod images;
mod routing;
mod tools;

#[test]
fn cached_default_normalizes_before_gui_injection_only_on_managed_requests() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let (fixture, _) = managed_fixture(&server);
    let old = crate::providers::CODEX_BASE_INSTRUCTIONS;
    let neutral = crate::providers::ANTIGRAVITY_BASE_INSTRUCTIONS;
    save_gui_prompt(&fixture, "custom rule");
    let worker = thread::spawn(move || {
        (0..4)
            .map(|_| reply(&server, json!([{"text":"hello"}])))
            .collect::<Vec<_>>()
    });
    let mut previous = Value::Null;
    for instructions in [
        json!(old),
        json!([{"type":"input_text","text":old},{"type":"text","text":old}]),
        json!(neutral),
        json!(format!("{old} extra")),
    ] {
        let response = turn(
            &fixture,
            None,
            json!({
                "model":"gemini-test","input":old,"instructions":instructions,"previous_response_id":previous
            }),
        );
        previous = response["id"].clone();
    }
    let requests = worker.join().unwrap();
    for (index, request) in requests.into_iter().enumerate() {
        let parts = &request["request"]["systemInstruction"]["parts"];
        match index {
            1 => assert_eq!(
                parts,
                &json!([{"text":"custom rule"},{"text":neutral},{"text":old}])
            ),
            3 => assert_eq!(parts[0]["text"], format!("custom rule\n\n{old} extra")),
            _ => assert_eq!(parts[0]["text"], format!("custom rule\n\n{neutral}")),
        }
        assert_eq!(request["request"]["contents"][0]["parts"][0]["text"], old);
    }
}

fn managed_fixture(upstream: &Server) -> (GuiRuntimeFixture, String) {
    TEST_ENDPOINT
        .set(format!("http://{}", upstream.server_addr()))
        .unwrap();
    let fixture = GuiRuntimeFixture::new(upstream);
    let app = fixture.app.handle();
    let id = save_test_login(&app.path().app_data_dir().unwrap(), "managed");
    account_selection::switch_account(app, GuiAccountSelection::Provider(id.clone())).unwrap();
    set(&fixture, Scope::AgentHub, true);
    (fixture, id)
}

fn post(base: &str, body: &Value) -> reqwest::blocking::Response {
    gui_runtime_client()
        .post(format!("{base}/responses"))
        .bearer_auth(GUI_TOKEN)
        .header("thread-id", "fixture-thread")
        .json(body)
        .send()
        .unwrap()
}

fn turn(fixture: &GuiRuntimeFixture, socket: Option<&mut Downstream>, mut body: Value) -> Value {
    let Some(socket) = socket else {
        let response = post(&fixture.base_url, &body);
        let status = response.status();
        let value: Value = response.json().unwrap();
        assert!(status.is_success(), "{status}: {value}");
        return value;
    };
    body["type"] = json!("response.create");
    send(socket, body);
    loop {
        let mut event = read(socket);
        match event["type"].as_str().unwrap() {
            "response.completed" => return event["response"].take(),
            "error" | "response.failed" | "response.incomplete" => panic!("{event}"),
            _ => {}
        }
    }
}

fn reply(upstream: &Server, parts: Value) -> Value {
    let mut request = receive(upstream);
    let wire = serde_json::from_reader(request.as_reader()).unwrap();
    let response = json!({"response":{"candidates":[{
        "finishReason":"STOP", "content":{"role":"model","parts":parts}
    }]}});
    let (ty, body) = if request.url().contains("streamGenerateContent") {
        ("text/event-stream", format!("data: {response}\n\n"))
    } else {
        ("application/json", response.to_string())
    };
    request
        .respond(
            Response::from_string(body)
                .with_header(Header::from_bytes("content-type", ty).unwrap()),
        )
        .unwrap();
    wire
}

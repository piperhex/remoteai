use super::*;
use crate::local_proxy::gui_images::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use tauri::async_runtime::block_on;

const FLASH: &str = "gemini-3.1-flash-image";
const BANANA: &str = "gemini-nano-banana-3";
const PNG: &[u8] = include_bytes!("../../../../../icons/32x32.png");

fn login_images(fixture: &GuiRuntimeFixture, id: &str) {
    let app = fixture.app.handle();
    let selection = |model: &str| ImageSelection::Provider {
        id: id.into(),
        model: model.into(),
    };
    let save = |model| block_on(codex_gui_set_image_account(app.clone(), selection(model)));
    for invalid in ["gemini-test", "claude-test", "gemini-unknown-image"] {
        assert!(save(invalid).is_err());
    }
    assert!(block_on(codex_gui_set_image_input_account(
        app.clone(),
        selection(FLASH)
    ))
    .is_err());
    assert_eq!(save(BANANA).unwrap(), selection(BANANA));
    let read = block_on(codex_gui_image_settings(app.clone())).unwrap();
    let settings = serde_json::to_value(read).unwrap();
    let account = settings["providers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|value| value["id"] == id)
        .unwrap();
    assert_eq!(account["models"], json!([FLASH, BANANA]));
    let inputs = account["imageInputModels"].as_array().unwrap();
    assert!(inputs.contains(&json!("gemini-test")));
    assert!(!inputs.contains(&json!(FLASH)));
    assert_eq!(
        settings["selection"],
        json!({"kind":"provider","id":id,"model":BANANA})
    );
    assert_eq!(settings["inputSelection"]["model"], "read-images");
}

fn image_post(base: &str, path: &str, body: Value) -> reqwest::blocking::Response {
    gui_runtime_client()
        .post(format!("{base}/images/{path}"))
        .bearer_auth(GUI_TOKEN)
        .json(&body)
        .send()
        .unwrap()
}

fn generated() -> Value {
    json!([{"inlineData":{"mimeType":"image/png","data":STANDARD.encode(PNG)}}])
}

fn reference() -> String {
    format!("data:image/png;base64,{}", STANDARD.encode(PNG))
}

#[test]
fn managed_image_settings_and_json_requests_obey_the_selected_output_model() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let (fixture, id) = managed_fixture(&server);
    let app = fixture.app.handle();
    let studio = AggregateTestServer::status(200);
    gui_image_provider(&resolve_paths(app).unwrap(), &studio.url);
    block_on(codex_gui_set_image_input_account(
        app.clone(),
        gui_provider_selection("read-images"),
    ))
    .unwrap();
    login_images(&fixture, &id);
    account_selection::switch_account(app, GuiAccountSelection::Provider("gui-runtime".into()))
        .unwrap();
    let invalid = json!({"model":"gpt-image-2","prompt":"test","size":"1024x1024"});
    let error = image_post(&fixture.base_url, "generations", invalid);
    assert_eq!(error.status(), 400);
    assert_eq!(error.json::<Value>().unwrap()["error"]["param"], "size");
    assert!(server.try_recv().unwrap().is_none());
    let worker = thread::spawn(move || [reply(&server, generated()), reply(&server, generated())]);
    for path in ["generations", "edits"] {
        let mut body = json!({"model":"gpt-image-2","prompt":"paint","n":1,
            "quality":"auto","size":"auto","output_format":"png","response_format":"b64_json"});
        if path == "edits" {
            body["images"] = json!([{"image_url":reference()}]);
        }
        let response = image_post(&fixture.base_url, path, body);
        let result: Value = response.error_for_status().unwrap().json().unwrap();
        assert_eq!(result["data"][0]["b64_json"], STANDARD.encode(PNG));
    }
    for (index, wire) in worker.join().unwrap().iter().enumerate() {
        assert_eq!(wire["model"], BANANA);
        let parts = &wire["request"]["contents"][0]["parts"];
        assert_eq!(parts.as_array().unwrap().len(), index + 1);
        assert_eq!(parts[0]["text"], "paint");
        if index == 1 {
            assert_eq!(parts[1], generated()[0]);
        }
    }
    assert_eq!(studio.calls(), 0);
}

pub(super) fn chat_image(model: &str) -> Value {
    json!({"model":model,"input":[{"role":"user","content":"private prior message"},
        {"role":"user","content":[{"type":"input_text","text":"draw"},
        {"type":"input_image","image_url":reference()}]}]})
}

#[test]
fn managed_reference_generation_uses_chat_preview_and_does_not_displace_vision_routing() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let (fixture, _) = managed_fixture(&server);
    let app = fixture.app.handle();
    let studio = AggregateTestServer::status(200);
    gui_image_provider(&resolve_paths(app).unwrap(), &studio.url);
    block_on(codex_gui_set_image_input_account(
        app.clone(),
        gui_provider_selection("read-images"),
    ))
    .unwrap();
    let worker = thread::spawn(move || [reply(&server, generated()), reply(&server, generated())]);
    for websocket in [false, true] {
        let mut socket = websocket.then(|| connect(&fixture.base_url, GUI_TOKEN).unwrap());
        let response = turn(&fixture, socket.as_mut(), chat_image(FLASH));
        let text = response["output"][0]["content"][0]["text"]
            .as_str()
            .unwrap();
        let url = text
            .strip_prefix("![Antigravity](")
            .unwrap()
            .strip_suffix(')')
            .unwrap();
        let path = url::Url::parse(url).unwrap().to_file_path().unwrap();
        assert!(path.starts_with(
            crate::codex_home::gui_home(app)
                .unwrap()
                .join("generated_images")
        ));
        assert_eq!(fs::read(path).unwrap(), PNG);
    }
    for sent in worker.join().unwrap() {
        assert_eq!(sent["model"], FLASH);
        assert!(!sent.to_string().contains("private prior message"));
        assert_eq!(sent["request"]["contents"][0]["parts"][1], generated()[0]);
    }
    assert_eq!(studio.calls(), 0);
    assert!(post(&fixture.base_url, &chat_image("gemini-test"))
        .status()
        .is_success());
    account_selection::switch_account(app, GuiAccountSelection::Provider("gui-runtime".into()))
        .unwrap();
    assert!(post(&fixture.base_url, &chat_image(FLASH))
        .status()
        .is_success());
    assert_eq!(studio.calls(), 2);
    for (_, body) in studio.requests.lock().unwrap().iter() {
        assert_eq!(body["model"], "read-images");
    }
}

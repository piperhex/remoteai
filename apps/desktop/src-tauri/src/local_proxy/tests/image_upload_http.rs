//! Exercise the requests that actually arrive at a loopback upstream, including multipart bytes.
use super::*;

mod cli;
mod isolation;
mod official;
mod protocols;
mod recovery;
mod routing;
mod runtime;

const PNG: &str =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ6sAAAAASUVORK5CYII=";
const MODEL: &str = "gpt-5.6-sol";

#[derive(Clone)]
struct Call {
    method: Method,
    path: String,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl Call {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.as_str())
    }

    fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap()
    }
}

type Reply = Response<Cursor<Vec<u8>>>;

fn reply(status: u16, body: Value) -> Reply {
    Response::from_string(body.to_string())
        .with_status_code(status)
        .with_header(Header::from_bytes("Content-Type", "application/json").unwrap())
}

fn completed() -> Reply {
    reply(
        200,
        json!({
            "id": format!("resp_{}", uuid::Uuid::new_v4()), "model": MODEL, "status":"completed",
            "output": [{"role":"assistant","type":"message","content":[{"type":"output_text","text":"ok"}]}],
            "usage":{"input_tokens":8, "output_tokens":2, "total_tokens":10}
        }),
    )
}

fn standard_reply(index: usize, call: &Call) -> Reply {
    if call.path.ends_with("/files") {
        reply(200, json!({"object":"file","id":format!("file-{index}")}))
    } else {
        completed()
    }
}

struct Mock {
    server: Arc<Server>,
    calls: Arc<Mutex<Vec<Call>>>,
    worker: Option<JoinHandle<()>>,
}

impl Mock {
    fn new(mut respond: impl FnMut(usize, &Call) -> Reply + Send + 'static) -> Self {
        let server = Arc::new(Server::http("127.0.0.1:0").unwrap());
        let calls = Arc::new(Mutex::new(Vec::new()));
        let incoming = server.clone();
        let captured = calls.clone();
        let worker = thread::spawn(move || {
            for mut request in incoming.incoming_requests() {
                let body = read_test_upstream_body(&mut request);
                let call = Call {
                    method: request.method().clone(),
                    path: request.url().to_string(),
                    headers: request
                        .headers()
                        .iter()
                        .map(|h| (h.field.to_string(), h.value.to_string()))
                        .collect(),
                    body,
                };
                let index = {
                    let mut calls = captured.lock().unwrap();
                    let index = calls.len();
                    calls.push(call.clone());
                    index
                };
                request.respond(respond(index, &call)).unwrap();
            }
        });
        Self {
            server,
            calls,
            worker: Some(worker),
        }
    }

    fn url(&self) -> String {
        format!("http://{}", self.server.server_addr())
    }

    fn provider(&self) -> ProviderProfile {
        let mut provider = openai_provider(format!("{}/v1", self.url()));
        provider.id = uuid::Uuid::new_v4().to_string();
        provider.kind = ProviderKind::Custom;
        provider.image_upload_enabled = Some(true);
        provider
    }

    fn calls(&self) -> Vec<Call> {
        self.calls.lock().unwrap().clone()
    }

    fn paths(&self) -> Vec<String> {
        self.calls().into_iter().map(|call| call.path).collect()
    }
}

impl Drop for Mock {
    fn drop(&mut self) {
        self.server.unblock();
        if let Some(worker) = self.worker.take() {
            if !thread::panicking() {
                worker.join().unwrap();
            }
        }
    }
}

fn image(data: &str) -> Value {
    json!({"type":"input_image","image_url":format!("data:image/png;base64,{data}"),"detail":"high"})
}

fn request() -> Value {
    json!({"model": MODEL, "input":[{"role":"user","content":[image(PNG),{"type":"input_text","text":"read"}]}]})
}

fn forward(
    provider: &ProviderProfile,
    input: &Value,
    headers: &[(String, String)],
) -> (u16, Vec<u8>) {
    let result = forward_provider_request(
        &Method::Post,
        "/v1/responses",
        headers,
        serde_json::to_vec(input).unwrap(),
        provider,
    )
    .unwrap();
    (result.status, read_upstream_payload(result))
}

fn send(provider: &ProviderProfile, body: &Value) {
    let (status, response) = forward(provider, body, &[]);
    assert_eq!(status, 200, "{}", String::from_utf8_lossy(&response));
}

fn first_image(call: &Call) -> Value {
    call.json()["input"][0]["content"][0].clone()
}

#[test]
fn repeated_user_and_tool_images_keep_order_detail_and_local_originals() {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    let upstream = Mock::new(standard_reply);
    let provider = upstream.provider();
    let mut body = request();
    send(&provider, &body);
    let input = body["input"].as_array_mut().unwrap();
    input.push(json!({"role":"user","content":[{"type":"input_text","text":"again?"}]}));
    send(&provider, &body);
    body["input"].as_array_mut().unwrap().extend([
        json!({"type":"function_call_output","call_id":"call-1","output":[image(PNG), image("AQID")]}),
        json!({"type":"custom_tool_call_output","call_id":"call-2","output":[image("AQID")]}),
    ]);
    send(&provider, &body);
    let calls = upstream.calls();
    assert_eq!(
        upstream.paths(),
        [
            "/v1/files",
            "/v1/responses",
            "/v1/responses",
            "/v1/files",
            "/v1/responses"
        ]
    );
    assert!(calls[0]
        .header("content-type")
        .unwrap()
        .starts_with("multipart/form-data; boundary="));
    let text = String::from_utf8_lossy(&calls[0].body);
    assert!(text.contains("name=\"purpose\"\r\n\r\nvision"));
    assert!(text.contains("filename=\"image.png\""));
    let bytes = STANDARD.decode(PNG).unwrap();
    assert!(calls[0].body.windows(bytes.len()).any(|part| part == bytes));
    for index in [1, 2, 4] {
        assert_eq!(
            first_image(&calls[index]),
            json!({"type":"input_image","file_id":"file-0","detail":"high"})
        );
        assert!(!String::from_utf8_lossy(&calls[index].body).contains("base64"));
    }
    let last = calls[4].json();
    assert_eq!(last["input"][2]["output"][0]["file_id"], "file-0");
    assert_eq!(last["input"][2]["output"][1]["file_id"], "file-3");
    assert_eq!(last["input"][3]["output"][0]["file_id"], "file-3");
    assert_eq!(last["input"][1], body["input"][1]);
    assert_eq!(body["input"][0]["content"][0], image(PNG));
}

#[test]
fn computer_tool_screenshot_reuses_the_file_and_preserves_the_call_and_acknowledgements() {
    let upstream = Mock::new(standard_reply);
    let provider = upstream.provider();
    let screenshot = json!({
        "type":"computer_call_output", "call_id":"screen-1",
        "acknowledged_safety_checks":[{"id":"check-1"}],
        "output":{"type":"computer_screenshot","image_url":image(PNG)["image_url"]}
    });
    let body = json!({"model":MODEL, "input":[screenshot]});
    send(&provider, &body);
    send(&provider, &body);
    assert_eq!(
        upstream.paths(),
        ["/v1/files", "/v1/responses", "/v1/responses"]
    );
    let mut expected = screenshot;
    expected["output"] = json!({"type":"computer_screenshot","file_id":"file-0"});
    for call in &upstream.calls()[1..] {
        assert_eq!(call.json()["input"][0], expected);
    }
    assert_eq!(
        body["input"][0]["output"]["image_url"],
        image(PNG)["image_url"]
    );
}

#[test]
fn ignores_text_urls_schemas_file_ids_and_non_image_attachments() {
    let upstream = Mock::new(standard_reply);
    let provider = upstream.provider();
    let content = json!([
        {"type":"input_text","text":image(PNG).to_string()},
        {"type":"input_image","image_url":"http://127.0.0.1:1/private"},
        {"type":"input_image","file_id":"existing"},
        {"type":"input_image","image_url":"data:image/png;base64,!!!"},
        {"type":"input_file","file_data":"data:image/png;base64,AQID"},
        {"type":"input_audio","input_audio":{"data":PNG,"format":"wav"}}
    ]);
    let body = json!({"model":MODEL,"input":[{"role":"user","content":content},
        {"type":"function_call","arguments":{"content":[image(PNG)]}}],
        "metadata":{"content":[image(PNG)]},"tools":[{"type":"function","name":"test","parameters":image(PNG)}]});
    send(&provider, &body);
    assert_eq!(upstream.paths(), ["/v1/responses"]);
    assert_eq!(upstream.calls()[0].json()["input"], body["input"]);
}

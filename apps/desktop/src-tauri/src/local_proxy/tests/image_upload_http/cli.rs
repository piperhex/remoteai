//! Exercise the real app-server HTTP wire format, explicitly gated on an installed Codex binary.
use super::*;

fn completion(index: usize) -> Reply {
    let id = format!("resp_{index}");
    let item = if index == 2 {
        json!({"type":"function_call", "id":"fc_1", "call_id":"call_fixture",
            "name":"picture_fixture", "arguments":"{}"})
    } else {
        json!({"type":"message", "id": format!("msg_{index}"), "role":"assistant",
            "content":[{"type":"output_text","text":"Fixture completed."}]})
    };
    let events = [
        json!({"type":"response.created", "response":{"id":id}}),
        json!({"type":"response.output_item.added","output_index":0,"item":item}),
        json!({"type":"response.output_item.done","output_index":0,"item":item}),
        json!({"type":"response.completed", "response":{"id":id,"output":[item],
          "usage":{"input_tokens":9,"output_tokens":5,"total_tokens":14}}}),
    ];
    let body = events
        .iter()
        .map(|event| format!("data: {event}\n\n"))
        .collect::<String>();
    Response::from_string(body)
        .with_header(Header::from_bytes("Content-Type", "text/event-stream").unwrap())
}

#[test]
fn installed_codex_reuses_images_through_http_tool_continuation_and_restart() {
    if std::env::var_os("REMOTEAI_IMAGE_TEST_CODEX").is_none()
        || run_gui_runtime_test_in_subprocess()
    {
        return;
    }
    let mut model_calls = 0;
    let upstream = Mock::new(move |index, call| {
        if call.path.ends_with("/files") {
            return standard_reply(index, call);
        }
        model_calls += 1;
        completion(model_calls)
    });
    let fixture = GuiRuntimeFixture::new(&upstream.server);
    runtime::set_upload(&fixture, "gui-runtime", true);
    let home = tempfile::tempdir().unwrap();
    let script = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../scripts/fixtures/provider-image-cli.mjs");
    let result = std::process::Command::new("node")
        .arg(script)
        .arg(home.path())
        .arg(&fixture.base_url)
        .arg(MODEL)
        .env(
            "REMOTEAI_TEST_PROXY_TOKEN",
            crate::codex_config::LOCAL_PROXY_TOKEN,
        )
        .output()
        .unwrap();
    runtime::cleanup_cache(&fixture);
    assert!(
        result.status.success(),
        "paths {:?}\n{}\n{}",
        upstream.paths(),
        String::from_utf8_lossy(&result.stdout),
        String::from_utf8_lossy(&result.stderr)
    );
    assert_eq!(
        upstream.paths(),
        [
            "/v1/files",
            "/v1/responses",
            "/v1/responses",
            "/v1/files",
            "/v1/responses",
            "/v1/responses"
        ]
    );
    let calls = upstream.calls();
    for index in [1, 2, 4, 5] {
        let wire = String::from_utf8_lossy(&calls[index].body);
        assert!(!wire.contains(";base64,"));
        let json = calls[index].json();
        let input = json["input"].as_array().unwrap();
        assert!(input.iter().any(|item| item["role"] == "user"
            && item["content"]
                .as_array()
                .is_some_and(|blocks| blocks.iter().any(|b| b["file_id"] == "file-0"))));
        if index >= 4 {
            assert!(input
                .iter()
                .any(|item| item["type"] == "function_call_output"
                    && item["output"][0]["file_id"] == "file-3"));
        }
    }
}

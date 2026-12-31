use super::*;

fn chat_reply() -> Reply {
    reply(
        200,
        json!({"id":"chat","model":MODEL, "choices":[{"index":0,"finish_reason":"stop",
        "message":{"role":"assistant","content":"ok"}}]}),
    )
}

fn with_tool_picture() -> Value {
    let mut body = request();
    body["input"].as_array_mut().unwrap().extend([
        json!({"type":"function_call","name":"read","call_id":"call_1","arguments":"{}"}),
        json!({"type":"function_call_output","call_id":"call_1","output":[
            {"type":"input_text","text":"Result"},image(PNG)
        ]}),
    ]);
    body
}

#[test]
fn automatic_endpoint_fallback_converts_the_original_image_for_chat() {
    let upstream = Mock::new(|index, call| match call.path.as_str() {
        "/v1/chat/completions" => chat_reply(),
        "/v1/responses" => reply(404, json!({"error":{"code":"unsupported_endpoint"}})),
        _ => standard_reply(index, call),
    });
    let provider = upstream.provider();
    send(&provider, &request());
    send(&provider, &request());
    assert_eq!(
        upstream.paths(),
        [
            "/v1/files",
            "/v1/responses",
            "/v1/chat/completions",
            "/v1/chat/completions"
        ]
    );
    for call in &upstream.calls()[2..] {
        let value = call.json();
        assert_eq!(
            value["messages"][0]["content"][0]["image_url"]["url"],
            image(PNG)["image_url"]
        );
        assert!(!value.to_string().contains("file-0"));
    }
}

#[test]
fn a_started_responses_fallback_is_not_hidden_by_the_initial_chat_error() {
    let upstream = Mock::new(|index, call| match call.path.as_str() {
        "/v1/chat/completions" => reply(404, json!({"error":{"code":"unsupported_endpoint"}})),
        "/v1/responses" => reply(
            503,
            json!({"id":"resp-submitted","usage":{"input_tokens":8}}),
        ),
        _ => standard_reply(index, call),
    });
    let mut provider = upstream.provider();
    provider.api_format = ProviderApiFormat::OpenaiChat;
    let (status, result) = forward(&provider, &request(), &[]);
    assert_eq!(status, 503);
    assert_eq!(
        serde_json::from_slice::<Value>(&result).unwrap()["id"],
        "resp-submitted"
    );
    assert_eq!(
        upstream.paths(),
        ["/v1/chat/completions", "/v1/files", "/v1/responses"]
    );
}

#[test]
fn explicit_per_model_chat_override_never_uploads() {
    let upstream = Mock::new(|_, _| chat_reply());
    let mut provider = upstream.provider();
    provider
        .model_api_formats
        .insert(MODEL.into(), ProviderApiFormat::OpenaiChat);
    send(&provider, &request());
    assert_eq!(upstream.paths(), ["/v1/chat/completions"]);
}

#[test]
fn messages_references_images_after_conversion_and_in_native_tool_results() {
    let upstream = Mock::new(|_, call| {
        if call.path.ends_with("/files") {
            return reply(200, json!({"type":"file","id":"file_native"}));
        }
        reply(
            200,
            json!({"id":"msg_1","model":MODEL,"stop_reason":"end_turn",
            "content":[{"type":"text","text":"ok"}], "usage":{"input_tokens":3,"output_tokens":2}}),
        )
    });
    let mut provider = upstream.provider();
    provider.api_format = ProviderApiFormat::AnthropicMessages;
    let mut body = with_tool_picture();
    body["max_output_tokens"] = json!(128);
    send(&provider, &body);
    let block =
        json!({"type":"image","source":{"type":"base64","media_type":"image/png","data":PNG}});
    let native = json!({"model":MODEL,"max_tokens":128,"messages":[{"role":"user","content":[
        {"type":"tool_result","tool_use_id":"test","content":[block]}
    ]}]});
    let payload = anthropic_upstream::forward_messages(native, &[], &provider).unwrap();
    assert_eq!(payload.status, 200);
    let calls = upstream.calls();
    assert_eq!(
        upstream.paths(),
        ["/v1/files", "/v1/messages", "/v1/messages"]
    );
    assert_eq!(calls[0].header("x-api-key"), Some("sk-upstream"));
    assert!(calls[0].header("anthropic-version").is_some());
    assert!(calls[0].header("authorization").is_none());
    assert!(!String::from_utf8_lossy(&calls[0].body).contains("purpose"));
    let source = json!({"type":"file","file_id":"file_native"});
    assert_eq!(
        calls[1].json()["messages"][0]["content"][0]["source"],
        source
    );
    assert_eq!(
        calls[1].json()["messages"][2]["content"][0]["content"][1]["source"],
        source
    );
    assert_eq!(
        calls[2].json()["messages"][0]["content"][0]["content"][0]["source"],
        source
    );
}

fn gemini_reply() -> Reply {
    reply(
        200,
        json!({"responseId":"gemini","candidates":[{"finishReason":"STOP",
        "content":{"role":"model","parts":[{"text":"Hello"}]}}],
        "usageMetadata":{"promptTokenCount":3,"candidatesTokenCount":2}}),
    )
}

#[test]
fn gemini_uses_same_origin_resumable_upload_and_file_data() {
    let upstream = Mock::new(|index, call| {
        let base = format!("http://{}", call.header("Host").unwrap());
        match index {
            0 => reply(200, json!({})).with_header(
                Header::from_bytes(
                    "X-Goog-Upload-URL",
                    format!("{base}/upload/v1beta/files?upload_id=mock"),
                )
                .unwrap(),
            ),
            1 => reply(
                200,
                json!({"file":{"uri":format!("{base}/v1beta/files/mock"),"state":"ACTIVE"}}),
            ),
            _ => gemini_reply(),
        }
    });
    let mut provider = upstream.provider();
    provider.base_url = format!("{}/v1beta", upstream.url());
    provider.api_format = ProviderApiFormat::GeminiGenerateContent;
    for _ in 0..2 {
        send(&provider, &with_tool_picture());
    }
    let calls = upstream.calls();
    assert_eq!(calls.len(), 4);
    assert_eq!(calls[0].path, "/upload/v1beta/files");
    assert_eq!(calls[0].header("x-goog-api-key"), Some("sk-upstream"));
    assert_eq!(calls[0].header("x-goog-upload-command"), Some("start"));
    assert_eq!(
        calls[1].header("x-goog-upload-command"),
        Some("upload, finalize")
    );
    assert!(calls[1].header("x-goog-api-key").is_none());
    for call in &calls[2..] {
        let body = call.json();
        let tool = &body["contents"][2]["parts"][0]["functionResponse"];
        assert_eq!(
            tool["parts"][0]["fileData"],
            body["contents"][0]["parts"][0]["fileData"]
        );
        assert_eq!(tool["response"]["output"], "Result");
        assert_eq!(
            call.json()["contents"][0]["parts"][0]["fileData"],
            json!({"fileUri":format!("{}/v1beta/files/mock",upstream.url()),"mimeType":"image/png"})
        );
    }
}

#[test]
fn gemini_rejects_file_identifiers_outside_the_selected_service_or_tenant() {
    for uri in [
        "https://other.example/v1beta/files/other",
        "/tenant/v1beta/files/other",
        "/v1beta/files/file?tenant=other",
        "/v1beta/files/other/file",
    ] {
        let upstream = Mock::new(move |index, call| {
            let base = format!("http://{}", call.header("host").unwrap());
            match index {
                0 => reply(200, json!({})).with_header(
                    Header::from_bytes(
                        "X-Goog-Upload-URL",
                        format!("{base}/upload/v1beta/files?upload_id=mock"),
                    )
                    .unwrap(),
                ),
                1 => {
                    let uri = if uri.starts_with('/') {
                        format!("{base}{uri}")
                    } else {
                        uri.to_owned()
                    };
                    reply(200, json!({"file":{"uri":uri,"state":"ACTIVE"}}))
                }
                _ => gemini_reply(),
            }
        });
        let mut provider = upstream.provider();
        provider.base_url = upstream.url();
        provider.api_format = ProviderApiFormat::GeminiGenerateContent;
        send(&provider, &request());
        let calls = upstream.calls();
        assert_eq!(calls.len(), 3);
        let part = &calls[2].json()["contents"][0]["parts"][0];
        assert_eq!(part["inlineData"]["data"], PNG);
        assert!(part.get("fileData").is_none());
    }
}

#[test]
fn gemini_rejects_upload_urls_for_other_origins_or_paths() {
    let other = Mock::new(standard_reply);
    for cross_origin in [true, false] {
        let foreign = other.url();
        let upstream = Mock::new(move |_, call| {
            if call.path.ends_with("/files") {
                let location = if cross_origin {
                    format!("{foreign}/upload/v1beta/files")
                } else {
                    format!("http://{}/other-tenant/files", call.header("host").unwrap())
                };
                return reply(200, json!({}))
                    .with_header(Header::from_bytes("X-Goog-Upload-URL", location).unwrap());
            }
            gemini_reply()
        });
        let mut provider = upstream.provider();
        provider.base_url = upstream.url();
        provider.api_format = ProviderApiFormat::GeminiGenerateContent;
        send(&provider, &request());
        assert_eq!(upstream.calls().len(), 2);
        assert_eq!(
            upstream.calls()[1].json()["contents"][0]["parts"][0]["inlineData"]["data"],
            PNG
        );
    }
    assert!(other.calls().is_empty());
}

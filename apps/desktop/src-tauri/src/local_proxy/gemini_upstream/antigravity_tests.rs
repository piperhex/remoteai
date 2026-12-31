use super::*;
use std::{io::Read, thread, time::Duration};
use tiny_http::{Header, Response, Server};

#[test]
fn antigravity_updates_only_cached_default_identity() {
    let old = crate::providers::CODEX_BASE_INSTRUCTIONS;
    let neutral = crate::providers::ANTIGRAVITY_BASE_INSTRUCTIONS;
    assert_eq!(
        old.replace("You are Codex, a coding agent.", "You are a coding agent."),
        neutral
    );
    assert!(!neutral.contains("Codex"));
    for first in [
        old.to_owned(),
        format!("{old} Additional rule."),
        neutral.to_owned(),
    ] {
        let body = json!({
            "systemInstruction":{"parts":[{"text":first},{"text":old}]},
            "contents":[{"role":"user", "parts":[{"text":old}]}]
        });
        let mut expected = body.clone();
        if first == old {
            expected["systemInstruction"]["parts"][0]["text"] = json!(neutral);
        }
        assert_eq!(
            envelope(&body, "gemini-test", "project")["request"],
            expected
        );
    }
}

#[test]
fn antigravity_http_preserves_tools_usage_and_streaming_for_all_cli_protocols() {
    for streaming in [false, true] {
        let server = Server::http("127.0.0.1:0").unwrap();
        let base = format!("http://{}", server.server_addr());
        let worker = thread::spawn(move || {
            let mut request = server
                .recv_timeout(Duration::from_secs(5))
                .unwrap()
                .unwrap();
            assert_eq!(
                request.url(),
                if streaming {
                    "/v1internal:streamGenerateContent?alt=sse"
                } else {
                    "/v1internal:generateContent"
                }
            );
            let authorization = request
                .headers()
                .iter()
                .find(|header| header.field.equiv("Authorization"))
                .unwrap();
            assert_eq!(authorization.value.as_str(), "Bearer private-access");
            assert!(!request
                .headers()
                .iter()
                .any(|header| header.field.equiv("x-goog-api-key")));
            let body: Value = serde_json::from_reader(request.as_reader()).unwrap();
            assert_eq!(body["project"], "project-1");
            assert_eq!(body["model"], "claude-test");
            assert_eq!(
                body["request"]["tools"][0]["functionDeclarations"][0]["parameters"]["type"],
                "object"
            );
            let value = json!({"response":{"candidates":[{"content":{"parts":[
                {"functionCall":{"name":"read_file","args":{"path":"README.md"}},"thoughtSignature":"signed"}
            ]},"finishReason":"STOP"}], "usageMetadata":{"promptTokenCount":10,"candidatesTokenCount":4}}});
            let body = if streaming {
                format!("data: {value}\n\n")
            } else {
                value.to_string()
            };
            request
                .respond(
                    Response::from_string(body).with_header(
                        Header::from_bytes(
                            "Content-Type",
                            if streaming {
                                "text/event-stream"
                            } else {
                                "application/json"
                            },
                        )
                        .unwrap(),
                    ),
                )
                .unwrap();
        });
        let input = json!({"model":"claude-test", "input":"read", "stream":streaming,
            "tools":[{"type":"function","name":"read_file","parameters":{"type":"object"}}]});
        let mut context = super::super::tests::managed_context(&input);
        context.streaming = streaming;
        let body = super::super::request::convert(&input, &context).unwrap();
        let credentials = Credentials {
            access_token: "private-access".into(),
            refresh_token: "private-refresh".into(),
            expires_at: 0,
            project: "project-1".into(),
            tier: "free-tier".into(),
        };
        let response = send_to(&body, &credentials, &context.model, streaming, &base).unwrap();
        let payload = super::super::framing::receive(response, context, None).unwrap();
        // Both Claude CLI and the Gemini CLI adapter consume the Messages protocol.
        let payload =
            super::super::super::convert_responses_payload(payload, streaming, "claude-test")
                .unwrap();
        let text = match payload.body {
            super::super::super::UpstreamBody::Buffered(bytes) => String::from_utf8(bytes).unwrap(),
            super::super::super::UpstreamBody::Streaming(mut reader) => {
                let mut text = String::new();
                reader.read_to_string(&mut text).unwrap();
                text
            }
        };
        assert!(text.contains("read_file"), "{text}");
        assert!(text.contains("tool_use"), "{text}");
        assert!(text.contains("README.md"), "{text}");
        assert!(text.contains("input_tokens"), "{text}");
        assert!(!text.contains("private-access"));
        worker.join().unwrap();
    }
}

#[test]
fn antigravity_envelope_does_not_mutate_input_and_preserves_top_level_errors() {
    let input =
        json!({"contents":[{"role":"model","parts":[{"thoughtSignature":"proof","text":""}]}]});
    let wrapped = envelope(&input, "gemini-test", "project");
    assert_eq!(wrapped["request"], input);
    let error = json!({"response":{},"error":{"code":403}});
    assert_eq!(unwrap(&error), &error);
}

#[test]
fn antigravity_nullable_types_in_large_tool_catalog() {
    let mut tools = vec![json!({"name":"other"}); 159];
    tools.push(json!({"name":"optional_args","parametersJsonSchema":{"type":"object","properties":{
    "a":{"type":["null","integer"]},"b":{"type":"string"},"c":{"type":["array","null"],"items":{"type":["string","number"]}}},"required":["b"]}}));
    let original = json!({"tools":[{"functionDeclarations":tools}]});
    let env = envelope(&original, "gemini-4-hydrogen-high", "test");
    let params = &env["request"]["tools"][0]["functionDeclarations"][159]["parameters"];
    assert_eq!(
        params["properties"]["a"],
        json!({"type":"integer","nullable":true})
    );
    assert_eq!(
        params["properties"]["c"],
        json!({"type":"array","nullable":true,"items":{"anyOf":[{"type":"string"},{"type":"number"}]}})
    );
    assert_eq!(params["required"], json!(["b"]));
    assert!(
        original["tools"][0]["functionDeclarations"][159]["parametersJsonSchema"]["properties"]
            ["a"]["type"]
            .is_array()
    );
}

#[test]
fn antigravity_combined_tools_keep_functions_and_standalone_search() {
    let body = json!({"tools":[{"functionDeclarations":[{"name":"test"}]},{"googleSearch":{}}],"toolConfig":{"functionCallingConfig":{"mode":"AUTO"}}});
    let env = envelope(&body, "gemini-4-hydrogen-high", "test");
    assert_eq!(env["request"]["toolConfig"], body["toolConfig"]);
    assert_eq!(env["request"]["tools"], json!([body["tools"][0]]));
    let mixed = json!({"tools":[{"googleSearch":{}, "functionDeclarations":[{"name":"test"}]}]});
    assert_eq!(
        envelope(&mixed, "gemini-test", "test")["request"]["tools"],
        env["request"]["tools"]
    );
    let search = json!({"tools":[{"googleSearch":{}}]});
    assert_eq!(envelope(&search, "gemini-test", "test")["request"], search);
}

#[test]
fn antigravity_gui_discriminators_and_unique_arrays() {
    let mut schema = json!({"type":"object","properties":{
        "command":{"oneOf":[{"type":"object","properties":{"action":{"const":"click"}}}]},
        "ids":{"type":"array","uniqueItems":true,"minItems":1,"items":{"type":"string"}},
        "const":{"type":"string"}
    }});
    adapt_schema(&mut schema);
    let fields = &schema["properties"];
    assert_eq!(
        fields["command"]["oneOf"][0]["properties"]["action"],
        json!({"type":"string","enum":["click"]})
    );
    assert_eq!(
        fields["ids"],
        json!({"type":"array","minItems":1,"items":{"type":"string"}})
    );
    assert_eq!(fields["const"]["type"], "string");
}

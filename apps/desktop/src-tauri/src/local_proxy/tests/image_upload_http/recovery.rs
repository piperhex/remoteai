use super::*;

#[test]
fn failed_new_upload_keeps_existing_references_before_and_after_the_failed_image() {
    let upstream = Mock::new(|index, call| {
        if index > 0 && call.path.ends_with("/files") {
            return reply(503, json!({"error":"try later"}));
        }
        standard_reply(index, call)
    });
    let provider = upstream.provider();
    send(&provider, &request());
    let mut mixed = request();
    mixed["input"][0]["content"] = json!([image(PNG), image("AQID"), image(PNG)]);
    send(&provider, &mixed);
    send(&provider, &mixed);
    assert_eq!(
        upstream.paths(),
        [
            "/v1/files",
            "/v1/responses",
            "/v1/files",
            "/v1/responses",
            "/v1/responses"
        ]
    );
    for call in &upstream.calls()[3..] {
        let parts = &call.json()["input"][0]["content"];
        assert_eq!(parts[0]["file_id"], "file-0");
        assert_eq!(parts[1], image("AQID"));
        assert_eq!(parts[2], parts[0]);
    }
}

#[test]
fn stale_reference_refreshes_only_after_a_clear_input_rejection() {
    let upstream = Mock::new(|index, call| {
        if index == 2 {
            return reply(
                404,
                json!({"error":{"code":"file_not_found","message":"No such file file-0"}}),
            );
        }
        standard_reply(index, call)
    });
    let provider = upstream.provider();
    for _ in 0..3 {
        send(&provider, &request());
    }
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
    assert_eq!(first_image(&calls[2])["file_id"], "file-0");
    for call in &calls[4..] {
        assert_eq!(first_image(call)["file_id"], "file-3");
    }
}

#[test]
fn parameter_rejection_replaces_only_the_expired_image() {
    let upstream = Mock::new(|index, call| {
        if index == 3 {
            return reply(
                400,
                json!({"error":{"code":"file_expired","param":"input[0].content[2].file_id"}}),
            );
        }
        standard_reply(index, call)
    });
    let provider = upstream.provider();
    let mut input = request();
    input["input"][0]["content"]
        .as_array_mut()
        .unwrap()
        .push(image("AQID"));
    for _ in 0..3 {
        send(&provider, &input);
    }
    let calls = upstream.calls();
    assert_eq!(
        upstream.paths(),
        [
            "/v1/files",
            "/v1/files",
            "/v1/responses",
            "/v1/responses",
            "/v1/files",
            "/v1/responses",
            "/v1/responses"
        ]
    );
    for index in [2, 3, 5, 6] {
        let body = calls[index].json();
        assert_eq!(body["input"][0]["content"][0]["file_id"], "file-0");
        let expected = if index < 4 { "file-1" } else { "file-4" };
        assert_eq!(body["input"][0]["content"][2]["file_id"], expected);
    }
}

#[test]
fn never_retries_a_clients_own_file_error_or_ambiguous_mixed_references() {
    let errors = [
        json!({"error":{"code":"file_not_found","message":"file-012 expired"}}),
        json!({"error":{"code":"file_expired","param":"input[0].content[2].file_id"}}),
        json!({"error":{"code":"file_not_found","file_id":"file-012"}}),
    ];
    for error in errors {
        let upstream = Mock::new(move |index, call| {
            if index == 0 {
                standard_reply(index, call)
            } else {
                reply(400, error.clone())
            }
        });
        let mut body = request();
        body["input"][0]["content"]
            .as_array_mut()
            .unwrap()
            .push(json!({"type":"input_image","file_id":"file-012"}));
        assert_eq!(forward(&upstream.provider(), &body, &[]).0, 400);
        assert_eq!(upstream.paths(), ["/v1/files", "/v1/responses"]);
    }
}

#[test]
fn upload_failure_keeps_images_and_avoids_repeated_probes() {
    for (status, body) in [
        (404, json!({"error":{"message":"Not found"}})),
        (500, json!({"error":{"message":"Service unavailable"}})),
        (200, json!({"id":"file-stale","expires_at":1})),
        (200, json!({"id":"https://other.example/foreign"})),
        (200, json!({"object":"response","id":"resp-1"})),
        (200, json!({"id":"resp-1","output":[]})),
        (200, json!({"id":".."})),
        (200, json!({"id":"file-1","expires_at":"invalid"})),
        (200, json!({"id":"file-1","status":"processing"})),
        (200, json!({"error":"missing id"})),
    ] {
        let upstream = Mock::new(move |_, call| {
            if call.path.ends_with("/files") {
                reply(status, body.clone())
            } else {
                completed()
            }
        });
        let provider = upstream.provider();
        send(&provider, &request());
        send(&provider, &request());
        assert_eq!(
            upstream.paths(),
            ["/v1/files", "/v1/responses", "/v1/responses"]
        );
        for call in &upstream.calls()[1..] {
            assert_eq!(first_image(call), image(PNG));
        }
    }
}

#[test]
fn explicit_file_id_incompatibility_falls_back_once_and_never_silently_drops_media() {
    let upstream = Mock::new(|index, call| {
        if index == 1 {
            return reply(
                400,
                json!({"error":{"code":"unknown_parameter", "param":"input[0].content[0].file_id"}}),
            );
        }
        standard_reply(index, call)
    });
    let provider = upstream.provider();
    send(&provider, &request());
    send(&provider, &request());
    assert_eq!(
        upstream.paths(),
        [
            "/v1/files",
            "/v1/responses",
            "/v1/responses",
            "/v1/responses"
        ]
    );
    assert_eq!(first_image(&upstream.calls()[1])["file_id"], "file-0");
    for call in &upstream.calls()[2..] {
        assert_eq!(first_image(call), image(PNG));
    }
}

#[test]
fn ambiguous_or_accepted_model_requests_are_never_replayed_and_errors_survive_inspection() {
    let rejected = json!({"error":{"code":"file_not_found","message":"file-0 expired"}});
    for (status, value) in [
        (500, rejected.clone()),
        (429, rejected.clone()),
        (200, rejected),
        (400, json!({"error":{"message":"Invalid request"}})),
        (
            400,
            json!({"error":{"message":"Unsupported model for file_id: file-0"}}),
        ),
        (
            400,
            json!({"error":{"message":"API key expired while resolving file_id: file-0"}}),
        ),
        (
            404,
            json!({"error":{"code":"model_not_found", "message":"Unknown model for file_id: file-0"}}),
        ),
        (
            400,
            json!({"error":{"param":"model","message":"Unsupported model for file_id: file-0"}}),
        ),
        (
            400,
            json!({"error":{"code":"file_expired", "details":[{"usage":{"input_tokens":1}}]}}),
        ),
        (
            404,
            json!({"error":{"code":"unsupported_endpoint"}, "responseId":"accepted"}),
        ),
        (
            400,
            json!({"error":{"code":"file_expired","response_id":"resp_1"}}),
        ),
        (
            422,
            json!({"id":"resp-started","error":{"code":"file_expired"}}),
        ),
        (
            404,
            json!({"usage":{"input_tokens":1},"error":{"code":"file_expired"}}),
        ),
        (400, json!({"error":{"message":"x".repeat(100_000)}})),
    ] {
        let expected = value.to_string().into_bytes();
        let upstream = Mock::new(move |index, call| {
            if index == 0 {
                standard_reply(index, call)
            } else {
                reply(status, value.clone())
            }
        });
        assert_eq!(
            forward(&upstream.provider(), &request(), &[]),
            (status, expected)
        );
        assert_eq!(upstream.paths(), ["/v1/files", "/v1/responses"]);
    }
}

#[test]
fn rate_limit_retries_only_unaccepted_image_requests() {
    for accepted in [false, true] {
        let upstream = Mock::new(move |index, call| {
            if index == 1 {
                let mut error = json!({"error":{"code":"rate_limit_exceeded"}});
                if accepted {
                    error["response_id"] = json!("resp-submitted");
                }
                return reply(429, error);
            }
            standard_reply(index, call)
        });
        let provider = upstream.provider();
        let mut waited = false;
        let result = retry_upstream_request_with(
            Duration::from_secs(30),
            || {
                forward_provider_request(
                    &Method::Post,
                    "/v1/responses",
                    &[],
                    serde_json::to_vec(&request()).unwrap(),
                    &provider,
                )
            },
            |_, _| false,
            |_| {
                assert!(!waited);
                waited = true;
                Duration::ZERO
            },
        )
        .unwrap();
        assert_eq!(waited, !accepted);
        assert_eq!(result.status, if accepted { 429 } else { 200 });
        assert_eq!(upstream.calls().len(), if accepted { 2 } else { 3 });
        for call in &upstream.calls()[1..] {
            assert_eq!(first_image(call)["file_id"], "file-0");
        }
    }
}

#[test]
fn stream_error_after_acceptance_is_not_a_reason_to_replay() {
    const EVENT: &str = "data: {\"type\":\"error\",\"code\":\"file_expired\"}\n\n";
    let upstream = Mock::new(|index, call| {
        if index == 0 {
            return standard_reply(index, call);
        }
        Response::from_string(EVENT)
            .with_header(Header::from_bytes("Content-Type", "text/event-stream").unwrap())
    });
    let mut input = request();
    input["stream"] = json!(true);
    assert_eq!(
        forward(&upstream.provider(), &input, &[]),
        (200, EVENT.as_bytes().to_vec())
    );
    assert_eq!(upstream.paths(), ["/v1/files", "/v1/responses"]);
}

#[test]
fn a_broken_reply_after_receiving_the_whole_body_never_resends_the_model_request() {
    use std::io::Write;
    for break_upload in [false, true] {
        let server = Server::http("127.0.0.1:0").unwrap();
        let mut provider = openai_provider(format!("http://{}/v1", server.server_addr()));
        provider.kind = ProviderKind::Custom;
        provider.image_upload_enabled = Some(true);
        let worker = thread::spawn(move || {
            let mut paths = Vec::new();
            let mut model = Value::Null;
            for mut request in server.incoming_requests() {
                let upload = request.url().ends_with("/files");
                let body = read_test_upstream_body(&mut request);
                paths.push(request.url().to_owned());
                if !upload {
                    model = serde_json::from_slice(&body).unwrap();
                }
                if upload == break_upload {
                    let mut writer = request.into_writer();
                    writer
                        .write_all(b"Invalid upstream headers\r\n\r\n")
                        .unwrap();
                    writer.flush().unwrap();
                } else if upload {
                    request
                        .respond(reply(200, json!({"id":"file-ok"})))
                        .unwrap();
                } else {
                    request.respond(completed()).unwrap();
                }
                if !upload {
                    break;
                }
            }
            assert!(server
                .recv_timeout(Duration::from_millis(400))
                .unwrap()
                .is_none());
            (paths, model)
        });
        let result = forward_provider_request(
            &Method::Post,
            "/v1/responses",
            &[],
            serde_json::to_vec(&request()).unwrap(),
            &provider,
        );
        assert_eq!(result.is_ok(), break_upload);
        let (paths, model) = worker.join().unwrap();
        assert_eq!(paths, ["/v1/files", "/v1/responses"]);
        let part = &model["input"][0]["content"][0];
        if break_upload {
            assert_eq!(*part, image(PNG));
        } else {
            assert_eq!(part["file_id"], "file-ok");
        }
    }
}

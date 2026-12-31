use super::*;

#[test]
fn mixed_native_search_is_reported_to_http_and_websocket_clients_only_when_disabled() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let upstream = Server::http("127.0.0.1:0").unwrap();
    let (fixture, _) = managed_fixture(&upstream);
    let worker = thread::spawn(move || {
        (0..4)
            .map(|_| reply(&upstream, json!([{"text":"done"}])))
            .collect::<Vec<_>>()
    });
    let search = json!({"type":"web_search"});
    let function = json!({"type":"function","name":"lookup"});
    let body = |tools| json!({"model":"gemini-test","input":"hello","tools":tools});
    for tools in [
        json!([search]),
        json!([function]),
        json!([search, function]),
    ] {
        let response = post(&fixture.base_url, &body(tools.clone()));
        let expected = (tools.as_array().unwrap().len() == 2).then_some("disabled_mixed_tools");
        assert_eq!(
            response
                .headers()
                .get("x-remoteai-native-search")
                .map(|h| h.to_str().unwrap()),
            expected
        );
        let response: Value = response.error_for_status().unwrap().json().unwrap();
        assert_eq!(
            response["metadata"]["remoteai_native_search"].as_str(),
            expected
        );
    }
    let mut ws = connect(&fixture.base_url, GUI_TOKEN).unwrap();
    let result = turn(&fixture, Some(&mut ws), body(json!([function, search])));
    assert_eq!(
        result["metadata"]["remoteai_native_search"],
        "disabled_mixed_tools"
    );
    let wire = worker.join().unwrap();
    assert_eq!(wire[0]["request"]["tools"], json!([{"googleSearch":{}}]));
    assert_eq!(
        wire[1]["request"]["tools"][0]["functionDeclarations"][0]["name"],
        "lookup"
    );
    for mixed in &wire[2..] {
        assert_eq!(mixed["request"]["tools"], wire[1]["request"]["tools"]);
    }
}

#[test]
fn invalid_constraints_do_not_reach_the_upstream_and_invalid_calls_do_not_reach_clients() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let (fixture, _) = managed_fixture(&server);
    let input = |parameter| {
        json!({
            "model":"gemini-test","input":"go","tools":[
                {"type":"function","name":"run","parameters":{"type":"object","properties":{"ids":parameter}}}
            ]
        })
    };
    let conflict = input(json!({"const":"open","enum":["closed"]}));
    let response = post(&fixture.base_url, &conflict);
    assert_eq!(response.status(), 400);
    assert_eq!(
        response.json::<Value>().unwrap()["error"]["code"],
        "invalid_tool_schema"
    );
    assert!(server.try_recv().unwrap().is_none());
    let worker = thread::spawn(move || {
        for _ in 0..3 {
            reply(
                &server,
                json!([{"functionCall":{"name":"run","args":{"ids":[1,1]}}}]),
            );
        }
    });
    let mut body = input(json!({"type":"array","uniqueItems":true}));
    let response = post(&fixture.base_url, &body);
    assert!(!response.status().is_success());
    assert!(!response.text().unwrap().contains("function_call"));
    body["stream"] = json!(true);
    let response = post(&fixture.base_url, &body).error_for_status().unwrap();
    check_sse_rejection(&response.text().unwrap());
    let mut socket = connect(&fixture.base_url, GUI_TOKEN).unwrap();
    body["type"] = json!("response.create");
    send(&mut socket, body);
    loop {
        let event = read(&mut socket);
        assert_ne!(event["item"]["type"], "function_call");
        assert_ne!(event["type"], "response.completed");
        if matches!(event["type"].as_str(), Some("error" | "response.failed")) {
            check_rejection(&event);
            break;
        }
    }
    worker.join().unwrap();
}

fn check_sse_rejection(events: &str) {
    assert!(!events.contains("function_call"));
    assert!(!events.contains("response.completed"));
    let failures: Vec<Value> = events
        .lines()
        .filter_map(|line| line.strip_prefix("data: "))
        .filter_map(|data| serde_json::from_str::<Value>(data).ok())
        .filter(|event| event["type"] == "response.failed")
        .collect();
    assert_eq!(failures.len(), 1);
    check_rejection(&failures[0]);
}

fn check_rejection(event: &Value) {
    assert_eq!(event["type"], "response.failed");
    let error = &event["response"]["error"];
    assert_eq!(error["code"], "invalid_prompt");
    assert_eq!(error["type"], "invalid_tool_call");
    let message = error["message"].as_str().unwrap();
    assert!(!message.is_empty());
    assert!(!message.contains("proxy_request_error:"));
}

fn numeric_error(server: &Server, status: u16) {
    let error =
        json!({"error":{"code":status,"message":"reason","details":[{"reason":"fixture"}]}});
    receive(server)
        .respond(
            Response::from_string(error.to_string())
                .with_status_code(status)
                .with_header(Header::from_bytes("Content-Type", "text/event-stream").unwrap()),
        )
        .unwrap();
}

#[test]
fn numeric_errors_under_sse_are_terminal_under_the_configured_retry_budget() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let (fixture, _) = managed_fixture(&server);
    tauri::async_runtime::block_on(set_upstream_429_retry_timeout(
        fixture.app.handle().clone(),
        1,
    ))
    .unwrap();
    let worker = thread::spawn(move || {
        for status in [400, 429, 400, 429] {
            numeric_error(&server, status);
        }
        reply(&server, json!([{"text":"recovered"}]));
        assert!(server
            .recv_timeout(Duration::from_millis(200))
            .unwrap()
            .is_none());
    });
    let mut body = json!({"model":"gemini-test","stream":true,"input":"hello"});
    for status in [400, 429] {
        let response = post(&fixture.base_url, &body);
        assert_eq!(response.status().as_u16(), status);
        assert!(response.headers()["content-type"]
            .to_str()
            .unwrap()
            .starts_with("application/json"));
        let response: Value = response.json().unwrap();
        assert_eq!(response["error"]["code"], status.to_string());
        assert_eq!(response["error"]["details"][0]["reason"], "fixture");
    }
    let mut socket = connect(&fixture.base_url, GUI_TOKEN).unwrap();
    body["type"] = json!("response.create");
    for status in [400, 429] {
        send(&mut socket, body.clone());
        let error = read(&mut socket);
        assert_eq!(error["type"], "error");
        assert_eq!(error["status"], status);
        assert_eq!(error["error"]["code"], status.to_string());
    }
    let recovered = turn(&fixture, Some(&mut socket), body);
    assert!(recovered.to_string().contains("recovered"));
    worker.join().unwrap();
}

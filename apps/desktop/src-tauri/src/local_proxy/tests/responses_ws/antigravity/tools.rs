use super::*;

fn search_request() -> Value {
    json!({"model":"claude-test", "input":"find a lookup tool", "tools":[
        {"type":"tool_search"},{"type":"function","name":"existing"}
    ]})
}

fn discovery(response: &Value) -> Value {
    let search = response["output"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["type"] == "tool_search_call")
        .unwrap();
    json!({"model":"claude-test","previous_response_id":response["id"],"input":[{
        "type":"tool_search_output","call_id":search["call_id"],"tools":[
            {"type":"namespace","name":"maps","tools":[
                {"type":"function","name":"lookup"},{"type":"function","name":"locate"},
                {"type":"function","name":"lookup"}
            ]},
            {"type":"namespace","name":"books","tools":[{"type":"function","name":"lookup"}]}
        ]
    }]})
}

fn results(response: &Value) -> Value {
    let mut output = Vec::new();
    for item in response["output"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|v| v["type"] == "function_call")
    {
        assert_eq!(item["name"], "lookup");
        assert_eq!(item["namespace"], ["maps", "books"][output.len()]);
        output.push(
            json!({"type":"function_call_output","call_id":item["call_id"],"output":"found"}),
        );
    }
    assert_eq!(output.len(), 2);
    json!({"model":"claude-test","previous_response_id":response["id"],"input":output})
}

fn tool_replies(server: Server) -> [Value; 2] {
    reply(
        &server,
        json!([{"functionCall":{"name":"tool_search","args":{"query":"lookup"}},
        "thoughtSignature":"search-proof"}]),
    );
    let search = reply(
        &server,
        json!([
            {"functionCall":{"name":"maps__lookup","args":{}},"thoughtSignature":"map-proof"},
            {"functionCall":{"name":"books__lookup","args":{}}}
        ]),
    );
    let results = reply(&server, json!([{"text":"finished"}]));
    [search, results]
}

fn check_turns(sent: [Value; 2]) {
    for (index, wire) in sent.iter().enumerate() {
        let request = &wire["request"];
        let names = request["tools"][0]["functionDeclarations"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v["name"].as_str().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(
            names,
            [
                "tool_search",
                "existing",
                "maps__lookup",
                "maps__locate",
                "books__lookup"
            ]
        );
        let history = &request["contents"];
        assert_eq!(
            history[2]["parts"][0]["functionResponse"]["response"],
            json!({"loaded":3})
        );
        for pair in 0..=index {
            let calls = history[1 + 2 * pair]["parts"].as_array().unwrap();
            let results = &history[2 + 2 * pair]["parts"];
            assert_eq!(calls.len(), 1 + pair);
            for (i, part) in calls.iter().enumerate() {
                let id = &part["functionCall"]["id"];
                assert!(id.as_str().unwrap().starts_with("gemini_call_"));
                assert_eq!(id, &results[i]["functionResponse"]["id"]);
            }
        }
    }
}

fn roundtrip(websocket_thread: Option<&str>) {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let (fixture, _) = managed_fixture(&server);
    let worker = thread::spawn(move || tool_replies(server));
    let mut socket =
        websocket_thread.map(|id| connect_thread(&fixture.base_url, GUI_TOKEN, id).unwrap());
    let mut submit = |body| turn(&fixture, socket.as_mut(), body);
    let first = submit(search_request());
    let second = submit(discovery(&first));
    let third = submit(results(&second));
    assert!(third.to_string().contains("finished"));
    check_turns(worker.join().unwrap());
}

#[test]
fn managed_http_restores_search_and_invokes_parallel_namespace_functions() {
    roundtrip(None);
}

#[test]
fn managed_websocket_preserves_search_and_invokes_parallel_namespace_functions() {
    roundtrip(Some("fixture-thread"));
}

#[test]
fn managed_websocket_can_continue_without_an_explicit_thread_header() {
    roundtrip(Some(""));
}

fn replacement_and_collision(websocket: bool) {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let (fixture, _) = managed_fixture(&server);
    let worker = thread::spawn(move || {
        let search = json!([{"functionCall":{"name":"tool_search","args":{"query":"lookup"}}}]);
        reply(&server, search.clone());
        let empty = reply(&server, search);
        let collision = reply(
            &server,
            json!([{"functionCall":{"name":"maps__lookup","args":{}}}]),
        );
        let replaced = reply(&server, json!([{"text":"done"}]));
        let cleared = reply(&server, json!([{"text":"done"}]));
        [empty, collision, replaced, cleared]
    });
    let mut socket = websocket.then(|| connect(&fixture.base_url, GUI_TOKEN).unwrap());
    let mut submit = |body| turn(&fixture, socket.as_mut(), body);
    let mut initial = search_request();
    initial["tools"][1]["name"] = json!("maps__lookup");
    let mut empty = discovery(&submit(initial));
    empty["input"][0]["tools"] = json!([]);
    let found = submit(empty);
    let response = submit(discovery(&found));
    let call = &response["output"][0];
    assert_eq!(call["name"], "maps__lookup");
    assert!(call["namespace"].is_null());
    let next = submit(
        json!({"model":"claude-test","previous_response_id":response["id"],
        "input":[{"type":"function_call_output","call_id":call["call_id"],"output":"found"}],
        "tools":[{"type":"function","name":"replacement"}]}),
    );
    submit(
        json!({"model":"claude-test","previous_response_id":next["id"],"input":"again","tools":[]}),
    );
    let [empty, collision, replaced, cleared] = worker.join().unwrap();
    let loaded = |wire: &Value, index: usize| {
        wire["request"]["contents"][index]["parts"][0]["functionResponse"]["response"]["loaded"]
            .clone()
    };
    assert_eq!(loaded(&empty, 2), 0);
    assert_eq!(loaded(&collision, 4), 2);
    let updated = replaced["request"]["tools"][0]["functionDeclarations"]
        .as_array()
        .unwrap();
    assert_eq!(updated.len(), 1);
    assert_eq!(updated[0]["name"], "replacement");
    assert!(cleared["request"].get("tools").is_none());
}

#[test]
fn managed_http_respects_empty_search_name_ownership_and_explicit_replacement() {
    replacement_and_collision(false);
}

#[test]
fn managed_websocket_does_not_reload_discarded_declarations_from_expanded_history() {
    replacement_and_collision(true);
}

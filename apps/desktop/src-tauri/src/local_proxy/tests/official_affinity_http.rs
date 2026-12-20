use super::*;

mod cli;

const STATE: &str = official_affinity::TURN_STATE;

struct Fixture {
    app: tauri::App<tauri::test::MockRuntime>,
    _directory: tempfile::TempDir,
    _upstream: AggregateOfficialUpstream,
    first: String,
    second: String,
}

impl Fixture {
    fn new(server: &Server) -> Self {
        let directory = tempfile::tempdir().unwrap();
        let app = tauri::test::mock_builder()
            .manage(tauri::path::AppDataDirectory(directory.path().to_owned()))
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let paths = resolve_paths(app.handle()).unwrap();
        // The two managed accounts have the same ChatGPT workspace header.
        let account = |email| {
            let member = aggregate_official_account(&paths, email);
            aggregate_api::member_account_id(&member)
                .unwrap()
                .to_owned()
        };
        Self {
            app,
            _directory: directory,
            _upstream: AggregateOfficialUpstream::set(&format!("http://{}", server.server_addr())),
            first: account("a@example.test"),
            second: account("b@example.test"),
        }
    }

    fn send(&self, account: &str, thread: &str, turn: &str) {
        let metadata = json!({"thread_id": thread, "turn_id": turn, "installation_id": "fixture"});
        let headers = [
            ("thread-id".into(), thread.to_owned()),
            ("X-Codex-Turn-Metadata".into(), metadata.to_string()),
            ("Cookie".into(), "__oailb=injected; session=private".into()),
            ("Set-Cookie".into(), "__cflb=injected".into()),
            ("X-Codex-Turn-State".into(), "untrusted".into()),
        ];
        let payload = forward_official(OfficialForwardRequest {
            app: self.app.handle(),
            method: &Method::Post,
            url: "/v1/responses",
            headers: &headers,
            body: br#"{"input":"hello","stream":true}"#.to_vec(),
            model: "test-model",
            session_id: Some(thread),
            account_id_override: Some(account),
        })
        .unwrap();
        assert_eq!(payload.status, 200);
        assert!(header_value(&payload.response_headers, "set-cookie").is_none());
        assert!(header_value(&payload.response_headers, STATE).is_none());
        read_upstream_payload(payload);
    }
}

fn receive(server: &Server) -> tiny_http::Request {
    let mut request = server
        .recv_timeout(Duration::from_secs(10))
        .unwrap()
        .unwrap();
    io::copy(request.as_reader(), &mut io::sink()).unwrap();
    request
}

fn cookie_pairs(value: &str) -> Vec<&str> {
    let mut pairs: Vec<_> = value.split("; ").collect();
    pairs.sort_unstable();
    pairs
}

fn verify(request: &tiny_http::Request, cookie: Option<&str>, state: Option<&str>) {
    for (name, expected) in [
        ("cookie", cookie),
        (STATE, state),
        ("set-cookie", None),
        ("x-models-etag", None),
        ("x-codex-credits-balance", None),
        ("x-codex-safety-buffering-enabled", None),
        ("cf-ray", None),
    ] {
        let actual: Vec<_> = request
            .headers()
            .iter()
            .filter(|h| h.field.equiv(name))
            .map(|h| h.value.as_str())
            .collect();
        // The jar may order cookies differently. Still require a single header and no duplicates.
        if let ("cookie", [header], Some(expected)) = (name, actual.as_slice(), expected) {
            assert_eq!(cookie_pairs(header), cookie_pairs(expected));
            continue;
        }
        assert_eq!(actual, expected.into_iter().collect::<Vec<_>>(), "{name}");
    }
}

fn respond(request: tiny_http::Request, cookie: &str, state: &str) {
    let event = r#"{"type":"response.completed","response":{"id":"test","output":[]}}"#;
    let mut response = Response::from_string(format!("data: {event}\n\n"));
    for (name, value) in [
        ("Content-Type", "text/event-stream"),
        ("Set-Cookie", cookie),
        ("Set-Cookie", "chatgpt_session=private; Path=/; HttpOnly"),
        (STATE, state),
        ("x-codex-credits-balance", "123"),
        ("x-codex-safety-buffering-enabled", "true"),
        ("x-models-etag", "catalog"),
        ("cf-ray", "diagnostic"),
    ] {
        response.add_header(Header::from_bytes(name, value).unwrap());
    }
    request.respond(response).unwrap();
}

fn serve_account_switch(server: Server) {
    for (cookie, state, new_cookie, new_state) in [
        (None, None, "__oailb=a; Path=/", "first"),
        (None, None, "__oailb=b; Path=/", "other-account"),
        (
            Some("__oailb=a"),
            Some("first"),
            "__oailb=updated; Path=/",
            "ignored",
        ),
        (
            Some("__oailb=updated"),
            Some("first"),
            "__oailb=; Path=/; Max-Age=0",
            "ignored",
        ),
        (None, None, "__oailb=next; Path=/", "next-turn"),
        (
            Some("__oailb=next"),
            None,
            "__oailb=other; Path=/",
            "other-thread",
        ),
        (
            Some("__oailb=b"),
            Some("other-account"),
            "__oailb=b; Path=/",
            "ignored",
        ),
    ] {
        let request = receive(&server);
        verify(&request, cookie, state);
        respond(request, new_cookie, new_state);
    }
}

#[test]
fn managed_accounts_share_connections_but_not_cookies_or_turn_state() {
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = Fixture::new(&server);
    let worker = thread::spawn(move || serve_account_switch(server));
    fixture.send(&fixture.first, "thread", "turn");
    fixture.send(&fixture.second, "thread", "turn");
    let history = HistoryQueueFixture::new();
    let guard = history.begin().unwrap();
    let scope = session_http::RequestScope::enter(Some(&guard));
    fixture.send(&fixture.first, "thread", "turn");
    drop(scope);
    let details = session_http::load(&history.id, guard.request_id()).unwrap();
    let sent = &details.upstream[0].request_headers;
    assert_eq!(header_value(sent, "cookie"), Some("__oailb=a"));
    assert_eq!(header_value(sent, STATE), Some("first"));
    fixture.send(&fixture.first, "thread", "turn");
    fixture.send(&fixture.first, "thread", "next");
    fixture.send(&fixture.first, "different", "next");
    fixture.send(&fixture.second, "thread", "turn");
    worker.join().unwrap();
}

#[test]
fn provider_using_the_same_host_cannot_read_or_replace_official_state() {
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = Fixture::new(&server);
    let provider = openai_provider(format!("http://{}", server.server_addr()));
    let worker = thread::spawn(move || {
        respond(receive(&server), "__oailb=official; Path=/", "official");
        let provider_request = receive(&server);
        verify(&provider_request, None, None);
        for key in [
            "x-codex-installation-id",
            "x-codex-routing-hint",
            "version",
            "content-encoding",
        ] {
            assert!(!provider_request
                .headers()
                .iter()
                .any(|h| h.field.equiv(key)));
        }
        assert!(provider_request
            .headers()
            .iter()
            .any(|h| { h.field.equiv("accept-encoding") && h.value.as_str() == "gzip" }));
        respond(provider_request, "__oailb=provider; Path=/", "provider");
        let official = receive(&server);
        verify(&official, Some("__oailb=official"), Some("official"));
        respond(official, "__oailb=official; Path=/", "official");
    });
    fixture.send(&fixture.first, "thread", "turn");
    let headers = [(
        "x-codex-turn-metadata".to_owned(),
        r#"{"thread_id":"thread","turn_id":"turn"}"#.to_owned(),
    )];
    let payload = forward_provider(
        &Method::Post,
        "/v1/responses",
        &headers,
        br#"{"input":"hello","stream":true}"#.to_vec(),
        &provider,
    )
    .unwrap();
    read_upstream_payload(payload);
    fixture.send(&fixture.first, "thread", "turn");
    worker.join().unwrap();
}

fn redirect(request: tiny_http::Request, url: &str, cookie: &str) {
    request
        .respond(
            Response::empty(307)
                .with_header(Header::from_bytes("Location", url).unwrap())
                .with_header(Header::from_bytes("Set-Cookie", cookie).unwrap()),
        )
        .unwrap();
}

fn verify_routing_headers(request: &tiny_http::Request, expected: bool) {
    for name in [
        "x-codex-installation-id",
        "x-codex-turn-metadata",
        "x-codex-routing-hint",
    ] {
        assert_eq!(
            request.headers().iter().any(|h| h.field.equiv(name)),
            expected,
            "{name}"
        );
    }
}

#[test]
fn redirects_refresh_cookies_on_origin_and_discard_state_for_the_rest_of_cross_origin_chains() {
    let server = Server::http("127.0.0.1:0").unwrap();
    let external = Server::http("127.0.0.1:0").unwrap();
    let fixture = Fixture::new(&server);
    let worker = thread::spawn(move || {
        let original = format!("http://{}/responses", server.server_addr());
        let other = format!("http://{}/responses", external.server_addr());
        respond(receive(&server), "__cflb=a; Path=/", "pinned");
        let request = receive(&server);
        verify(&request, Some("__cflb=a"), Some("pinned"));
        redirect(request, "/responses/compact", "__cflb=b; Path=/");
        let compact = receive(&server);
        verify(&compact, Some("__cflb=b"), Some("pinned"));
        verify_routing_headers(&compact, true);
        redirect(compact, &other, "__cflb=c; Path=/");
        let offsite = receive(&external);
        verify(&offsite, None, None);
        verify_routing_headers(&offsite, false);
        redirect(offsite, &original, "__cflb=external; Path=/");
        let returned = receive(&server);
        verify(&returned, None, None);
        verify_routing_headers(&returned, false);
        respond(returned, "__cflb=external; Path=/", "external");
        let final_request = receive(&server);
        verify(&final_request, Some("__cflb=c"), Some("pinned"));
        respond(final_request, "__cflb=c; Path=/", "ignored");
    });
    for _ in 0..3 {
        fixture.send(&fixture.first, "thread", "turn");
    }
    worker.join().unwrap();
}

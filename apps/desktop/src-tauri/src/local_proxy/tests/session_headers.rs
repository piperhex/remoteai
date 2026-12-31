use super::*;

fn pairs(block: &str) -> Vec<(String, String)> {
    block
        .lines()
        .skip(1)
        .filter_map(|line| line.split_once(": "))
        .map(|(name, value)| (name.to_owned(), value.to_owned()))
        .collect()
}

fn normalized(mut fields: Vec<(String, String)>) -> Vec<(String, String)> {
    for (name, _) in &mut fields {
        name.make_ascii_lowercase();
    }
    fields.sort_by(|a, b| a.0.cmp(&b.0));
    fields
}

fn serve_provider(upstream: Server) -> Vec<(String, String)> {
    let mut request = upstream
        .recv_timeout(LAN_HTTP_TEST_TIMEOUT)
        .unwrap()
        .unwrap();
    let fields = request
        .headers()
        .iter()
        .map(|h| (h.field.to_string(), h.value.to_string()))
        .collect();
    io::copy(request.as_reader(), &mut io::sink()).unwrap();
    request
        .respond(
            Response::from_string(r#"{"id":"demo","status":"completed","output":[]}"#)
                .with_header(
                    Header::from_bytes("Content-Type", "application/json; charset=utf-8").unwrap(),
                )
                .with_header(Header::from_bytes("Set-Cookie", "id=demo-provider").unwrap())
                .with_header(Header::from_bytes("X-Request-Id", "demo-upstream").unwrap()),
        )
        .unwrap();
    fields
}

#[test]
fn proxy_roundtrip_separates_the_two_credentials_and_preserves_the_forwarding_policy() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let upstream = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&upstream);
    let base = fixture.external_listener();
    let session = uuid::Uuid::new_v4().to_string();
    let worker = thread::spawn(move || serve_provider(upstream));
    let response = gui_runtime_client()
        .post(format!("{base}/responses"))
        .bearer_auth("external-key")
        .header("thread-id", &session)
        .header("Cookie", "id=demo-client")
        .json(&json!({"model": "gpt-5.6-sol", "input":"hello", "stream":false}))
        .send()
        .unwrap()
        .error_for_status()
        .unwrap();
    let client_fields = response
        .headers()
        .iter()
        .map(|(k, v)| (k.to_string(), v.to_str().unwrap().to_owned()))
        .collect::<Vec<_>>();
    response.bytes().unwrap();
    let upstream_fields = worker.join().unwrap();
    let app = fixture.app.handle();
    let details =
        tauri::async_runtime::block_on(get_proxy_session_headers(app.clone(), session.clone(), 1))
            .unwrap();
    assert_eq!(
        normalized(details.response_headers.clone()),
        normalized(client_fields)
    );
    assert_eq!(details.upstream.len(), 1);
    assert_eq!(
        normalized(details.upstream[0].request_headers.clone()),
        normalized(upstream_fields)
    );
    assert_boundary_credentials(&details);
    let listed = proxy_session_request_view(&session, ProxyHistoryView::Summary).unwrap();
    assert_eq!(
        serde_json::to_value(&listed).unwrap()[0]["http"]["protocol"],
        "HTTP"
    );
    assert_no_credentials(&serde_json::to_string(&listed).unwrap());
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("diagnostics.jsonl");
    export_diagnostic_logs_blocking(app, path.to_str().unwrap()).unwrap();
    let logs = fs::read_to_string(path).unwrap();
    assert!(logs.contains("request_received"));
    assert_no_credentials(&logs);
}

fn assert_no_credentials(text: &str) {
    assert!(!text.contains("external-key") && !text.contains("sk-upstream"));
    assert!(!text.contains("demo-client") && !text.contains("demo-provider"));
}

fn assert_boundary_credentials(details: &session_http::HeaderDetails) {
    let hop = &details.upstream[0];
    assert_eq!(
        header_value(&details.request_headers, "authorization"),
        Some("Bearer external-key")
    );
    assert_eq!(
        header_value(&details.request_headers, "cookie"),
        Some("id=demo-client")
    );
    assert_eq!(
        header_value(&hop.request_headers, "authorization"),
        Some("Bearer sk-upstream")
    );
    assert!(header_value(&hop.request_headers, "cookie").is_none());
    assert_eq!(
        header_value(&hop.response_headers, "set-cookie"),
        Some("id=demo-provider")
    );
    assert_eq!(
        header_value(&hop.response_headers, "x-request-id"),
        Some("demo-upstream")
    );
    assert!(header_value(&details.response_headers, "set-cookie").is_none());
    assert!(header_value(&details.response_headers, "x-request-id").is_none());
}

#[test]
fn upstream_fields_match_the_wire_before_gzip_decoding() {
    let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/v1/responses", server.local_addr().unwrap());
    let worker = thread::spawn(move || {
        let (socket, _) = server.accept().unwrap();
        socket
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let mut peer = SseWireClient {
            reader: BufReader::new(socket),
        };
        let headers = peer.headers();
        peer.reader.read_exact(&mut [0; 2]).unwrap();
        let mut gzip = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        gzip.write_all(b"data: [DONE]\n\n").unwrap();
        let compressed = gzip.finish().unwrap();
        let reply = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream; charset=utf-8\r\n\
             Content-Encoding: gzip\r\nContent-Length: {}\r\nX-Empty: \r\n\
             Set-Cookie: first=1\r\nSet-Cookie: second=2\r\nConnection: close\r\n\r\n",
            compressed.len()
        );
        peer.send(&reply);
        peer.reader.get_mut().write_all(&compressed).unwrap();
        (pairs(&headers), pairs(&reply))
    });
    let fixture = HistoryQueueFixture::new();
    let guard = fixture.begin().unwrap();
    let _scope = session_http::RequestScope::enter(Some(&guard));
    let client = Client::new();
    let response = send_with_timeout_retries(
        || {
            client
                .post(&url)
                .bearer_auth("demo")
                .header("X-Test", "A")
                .header("X-Test", "B")
                .body("{}")
        },
        "test",
    )
    .unwrap();
    assert!(!response.headers().contains_key("content-encoding"));
    assert!(!response.headers().contains_key("content-length"));
    assert_eq!(response.bytes().unwrap(), b"data: [DONE]\n\n");
    let (incoming, outgoing) = worker.join().unwrap();
    let details = session_http::load(&fixture.id, guard.request_id()).unwrap();
    let hop = &details.upstream[0];
    assert_eq!(header_value(&incoming, "accept-encoding"), Some("gzip"));
    assert_eq!(
        normalized(hop.request_headers.clone()),
        normalized(incoming)
    );
    assert_eq!(
        normalized(hop.response_headers.clone()),
        normalized(outgoing)
    );
}

const DELTA: &[u8] = b"data: {\"type\":\"response.output_text.delta\",\"delta\":\"ok\"}\n\n";
const DONE: &[u8] = b"data: {\"type\":\"response.completed\",\"response\":{\"id\":\"test\"}}\n\n";

fn stream_zstd(socket: TcpStream, finish: mpsc::Receiver<()>) -> Vec<(String, String)> {
    socket
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    let mut peer = SseWireClient {
        reader: BufReader::new(socket),
    };
    let headers = pairs(&peer.headers());
    let length = header_value(&headers, "content-length")
        .unwrap()
        .parse()
        .unwrap();
    let mut compressed = vec![0; length];
    peer.reader.read_exact(&mut compressed).unwrap();
    let data = zstd::stream::decode_all(compressed.as_slice()).unwrap();
    let json: Value = serde_json::from_slice(&data).unwrap();
    assert_eq!(json["reasoning"]["context"], "all_turns");
    assert_eq!(json["service_tier"], "priority");
    assert_eq!(header_value(&headers, "content-encoding"), Some("zstd"));
    assert_eq!(header_value(&headers, "accept-encoding"), Some("zstd,gzip"));
    assert_eq!(
        header_value(&headers, "x-codex-routing-hint"),
        Some("model=live;tier=priority")
    );
    assert_eq!(
        header_value(&headers, "x-codex-installation-id"),
        Some("fixture")
    );

    // Pause mid-frame. A decoder that buffers the whole response will time out here.
    let mut encoder = zstd::stream::write::Encoder::new(Vec::new(), 0).unwrap();
    encoder.write_all(DELTA).unwrap();
    encoder.flush().unwrap();
    let split = encoder.get_ref().len();
    encoder.write_all(DONE).unwrap();
    let data = encoder.finish().unwrap();
    peer.send(&format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Encoding: zstd\r\n\
         Content-Length: {}\r\nConnection: close\r\n\r\n",
        data.len()
    ));
    peer.reader.get_mut().write_all(&data[..split]).unwrap();
    finish.recv_timeout(Duration::from_secs(10)).unwrap();
    peer.reader.get_mut().write_all(&data[split..]).unwrap();
    headers
}

#[test]
fn official_zstd_stream_delivers_the_first_delta_while_wire_headers_are_available() {
    let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/responses", server.local_addr().unwrap());
    let (release, finish) = mpsc::channel();
    let worker = thread::spawn(move || stream_zstd(server.accept().unwrap().0, finish));
    let app = breakdown_responsiveness_test_app();
    let fixture = HistoryQueueFixture::new();
    let guard = fixture.begin().unwrap();
    let _scope = session_http::RequestScope::enter(Some(&guard));
    let mut payload = send_official_request(
        app.handle(),
        &Client::new(),
        &OfficialHttpRequest {
            method: &Method::Post,
            url: &url,
            headers: &lite_test_headers(),
            body: br#"{"model":"live","service_tier":"priority","stream":true,
                "client_metadata":{"x-codex-installation-id":"fixture"}}"#,
        },
        &lite_credentials(),
    )
    .unwrap();
    assert_eq!(
        payload.token_usage_service_tier.as_deref(),
        Some("priority")
    );
    assert!(header_value(&payload.response_headers, "content-encoding").is_none());
    let UpstreamBody::Streaming(reader) = &mut payload.body else {
        panic!("expected a streaming response");
    };
    let mut first = vec![0; DELTA.len()];
    reader.read_exact(&mut first).unwrap();
    assert_eq!(first, DELTA);
    let details = session_http::load(&fixture.id, guard.request_id()).unwrap();
    let hop = &details.upstream[0];
    assert_eq!(
        header_value(&hop.response_headers, "content-encoding"),
        Some("zstd")
    );
    assert!(header_value(&hop.response_headers, "content-length").is_some());
    release.send(()).unwrap();
    assert_eq!(read_upstream_payload(payload), DONE);
    assert_eq!(
        normalized(hop.request_headers.clone()),
        normalized(worker.join().unwrap())
    );
}

#[test]
fn client_fields_match_the_wire_for_buffered_errors_and_repeated_names() {
    let server = Server::http("127.0.0.1:0").unwrap();
    let mut client = SseWireClient::new(server.server_addr().to_ip().unwrap());
    let session = uuid::Uuid::new_v4().to_string();
    let request = format!(
        "POST /v1/responses?debug=unused HTTP/1.1\r\nHost: localhost\r\nthread-id: {session}\r\n\
         Authorization: Bearer fixture-client\r\nX-Api-Key: fixture-key\r\nCookie: id=fixture-cookie\r\n\
         X-Trace: first\r\nX-Trace: second\r\nX-Empty: \r\nAccept: application/json, */*;q=0.3\r\n\
         Content-Type: application/json; charset=utf-8\r\nContent-Length: 2\r\n\r\n"
    );
    client.send(&format!("{request}{{}}"));
    let mut incoming = server
        .recv_timeout(Duration::from_secs(3))
        .unwrap()
        .unwrap();
    let mut body = Vec::new();
    incoming.as_reader().read_to_end(&mut body).unwrap();
    let headers = incoming
        .headers()
        .iter()
        .map(|header| (header.field.to_string(), header.value.to_string()))
        .collect::<Vec<_>>();
    let guard = begin_proxy_session_request(&headers, None, &body, None);
    let mut payload = json_payload(429, json!({"error":"busy"}));
    payload.response_headers = vec![
        ("Retry-After".into(), "Wed, 21 Oct 2026 07:28:00 GMT".into()),
        ("X-Trace".into(), "value: after colon".into()),
        ("Set-Cookie".into(), "a=one; HttpOnly".into()),
        ("Set-Cookie".into(), "b=two; Secure".into()),
    ];
    respond_session_payload(incoming, payload, Some(&guard));
    let wire = client.headers();
    assert!(
        wire.contains("Content-Length: ") && wire.contains("Date: ") && wire.contains("Server: ")
    );
    let details = session_http::load(&session, guard.request_id()).unwrap();
    assert_eq!(details.request_headers, pairs(&request));
    assert_eq!(details.response_headers, pairs(&wire));
    assert!(details.upstream.is_empty());
    assert!(!serde_json::to_string(&details)
        .unwrap()
        .contains("debug=unused"));
    drop(guard);
    proxy_sessions().lock().unwrap().remove(&session);
}

#[test]
fn upstream_redirects_keep_each_exchange_without_expanding_the_forwarding_policy() {
    let first = Server::http("127.0.0.1:0").unwrap();
    let second = Server::http("127.0.0.1:0").unwrap();
    let url = format!("http://{}/v1/responses", first.server_addr());
    let target = format!("http://{}/redirected", second.server_addr());
    let worker = thread::spawn(move || {
        let next = first.recv_timeout(Duration::from_secs(5)).unwrap().unwrap();
        next.respond(
            Response::empty(307).with_header(Header::from_bytes("Location", target).unwrap()),
        )
        .unwrap();
        let final_request = second
            .recv_timeout(Duration::from_secs(5))
            .unwrap()
            .unwrap();
        assert!(!final_request
            .headers()
            .iter()
            .any(|header| header.field.equiv("Authorization")));
        final_request
            .respond(
                Response::from_string("{}")
                    .with_header(Header::from_bytes("X-Request-Id", "upstream-id").unwrap())
                    .with_header(Header::from_bytes("Set-Cookie", "a=one").unwrap())
                    .with_header(Header::from_bytes("Set-Cookie", "b=two").unwrap()),
            )
            .unwrap();
    });
    let fixture = HistoryQueueFixture::new();
    let guard = fixture.begin().unwrap();
    let scope = session_http::RequestScope::enter(Some(&guard));
    let client = Client::new();
    let response = send_with_timeout_retries(
        || {
            client
                .post(&url)
                .bearer_auth("fixture-provider")
                .header("X-Extra", "retained")
                .body("{}")
        },
        "test",
    )
    .unwrap();
    let payload = stream_response(response).unwrap();
    drop(scope);
    assert!(session_http::Tracker::current().is_none());
    assert!(payload.response_headers.is_empty());
    let details = session_http::load(&fixture.id, guard.request_id()).unwrap();
    assert_eq!(details.upstream.len(), 2);
    let first = &details.upstream[0];
    let last = &details.upstream[1];
    assert_eq!(first.status_code, Some(307));
    assert_eq!(
        header_value(&first.request_headers, "authorization"),
        Some("Bearer fixture-provider")
    );
    assert_eq!(
        header_value(&first.request_headers, "content-length"),
        Some("2")
    );
    assert_eq!(last.status_code, Some(200));
    assert!(header_value(&last.request_headers, "authorization").is_none());
    assert_eq!(
        header_value(&last.request_headers, "x-extra"),
        Some("retained")
    );
    assert_eq!(
        header_value(&last.response_headers, "x-request-id"),
        Some("upstream-id")
    );
    let cookies: Vec<_> = last
        .response_headers
        .iter()
        .filter(|(name, _)| name == "set-cookie")
        .map(|(_, value)| value.as_str())
        .collect();
    assert_eq!(cookies, ["a=one", "b=two"]);
    worker.join().unwrap();
}

#[test]
fn details_are_isolated_by_request_and_never_enter_bulk_history_or_body_views() {
    let fixture = HistoryQueueFixture::new();
    let begin = |token: &str| {
        begin_proxy_session_request(
            &[
                ("thread-id".to_owned(), fixture.id.clone()),
                ("Authorization".to_owned(), token.to_owned()),
            ],
            None,
            b"{}",
            None,
        )
    };
    let one = begin("Bearer fixture-first");
    let two = begin("Bearer fixture-second");
    session_http::record_wire_headers(
        &two,
        b"HTTP/1.1 200 OK\r\nSet-Cookie: fixture-session=2\r\n\r\n",
    );
    let first = session_http::load(&fixture.id, one.request_id()).unwrap();
    let second = session_http::load(&fixture.id, two.request_id()).unwrap();
    assert_eq!(first.request_headers[1].1, "Bearer fixture-first");
    assert!(first.response_headers.is_empty());
    assert_eq!(second.request_headers[1].1, "Bearer fixture-second");
    assert_eq!(second.response_headers[0].1, "fixture-session=2");
    assert!(session_http::load(&fixture.id, 0).is_err());
    assert!(session_http::load(&fixture.id, 3).is_err());
    assert!(session_http::load("another-session", 1).is_err());
    for view in [
        ProxyHistoryView::Summary,
        ProxyHistoryView::Full,
        ProxyHistoryView::Request(2),
    ] {
        let listed = proxy_session_request_view(&fixture.id, view).unwrap();
        assert!(!serde_json::to_string(&listed).unwrap().contains("fixture-"));
        assert_eq!(listed[0].http.as_ref().unwrap().header_revision, Some(2));
    }
}

#[test]
fn synthetic_conversation_id_is_not_a_client_header() {
    let body = anthropic_session_test_body(Some(json!({"session_id":"synthetic"})));
    let guard =
        tracked_anthropic_test_request(&[("x-session-id".into(), "private-id".into())], &body);
    let id = guard.session_id().to_owned();
    let details = session_http::load(&id, guard.request_id()).unwrap();
    assert_eq!(
        details.request_headers,
        [("x-session-id".to_owned(), "private-id".to_owned())]
    );
    drop(guard);
    remove_anthropic_test_sessions(&[id]);
}

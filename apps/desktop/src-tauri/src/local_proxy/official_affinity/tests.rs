use super::*;

fn response(cookies: &[&str], state: &str) -> HeaderMap {
    let mut headers = HeaderMap::new();
    for cookie in cookies {
        headers.append(SET_COOKIE, HeaderValue::from_str(cookie).unwrap());
    }
    headers.insert(TURN_STATE, HeaderValue::from_str(state).unwrap());
    headers
}

fn context() -> Affinity {
    Affinity {
        cookies: Arc::default(),
        turn: Some(Arc::default()),
    }
}

fn outbound(affinity: &Affinity, url: &Url) -> HeaderMap {
    let mut headers = HeaderMap::new();
    affinity.apply(url, &Method::POST, &mut headers);
    headers
}

fn cookies(headers: &HeaderMap) -> Vec<&str> {
    let Some(value) = headers.get(COOKIE) else {
        return Vec::new();
    };
    assert!(value.is_sensitive());
    let mut values: Vec<_> = value.to_str().unwrap().split("; ").collect();
    values.sort_unstable();
    values
}

fn routing_headers() -> HeaderMap {
    let future =
        (chrono::Utc::now() + chrono::Duration::hours(1)).format("%a, %d %b %Y %H:%M:%S GMT");
    response(
        &[
            "__oailb=route; Path=/; Max-Age=3600; HttpOnly; Secure; SameSite=Lax",
            &format!(
                "__cf_bm=bm; HttpOnly; SameSite=None; Partitioned; Secure; \
                Path=/; Domain=chatgpt.com; Expires={future}"
            ),
            &format!("__cflb=lb; HttpOnly; SameSite=None; Secure; Path=/; Expires={future}"),
            "cf_chl_rc_i=challenge; Secure; Path=/backend-api/codex/responses",
            "_cfuvid=expired; Path=/; Expires=Wed, 01 Jan 2020 00:00:00 GMT",
            "cf_clearance=other; Domain=example.test; Secure; Path=/",
            "__cfseq=unrelated; Path=/other",
            "chatgpt_session=account; Secure; Path=/",
            "__Secure-next-auth.session-token=secret; Secure; Path=/",
            "not__oailb=other; Secure; Path=/",
            "invalid",
        ],
        "first",
    )
}

#[test]
fn repeated_secure_routing_cookies_honor_scope_expiration_and_replacement() {
    let url = Url::parse(&official_url("responses")).unwrap();
    let affinity = context();
    let headers = routing_headers();
    affinity.observe(&url, &Method::POST, StatusCode::OK, &headers);
    let next = outbound(&affinity, &url);
    assert_eq!(
        cookies(&next),
        [
            "__cf_bm=bm",
            "__cflb=lb",
            "__oailb=route",
            "cf_chl_rc_i=challenge"
        ]
    );
    assert!(next[TURN_STATE].is_sensitive());
    assert_eq!(next[TURN_STATE], "first");
    let models = outbound(&affinity, &url.join("models").unwrap());
    assert_eq!(
        cookies(&models),
        ["__cf_bm=bm", "__cflb=lb", "__oailb=route"]
    );
    assert!(!models.contains_key(TURN_STATE));
    let update = response(
        &[
            "__oailb=new; Path=/; Secure",
            "__cf_bm=; Domain=chatgpt.com; Path=/; Max-Age=0; Secure",
            "__cflb=gone; Path=/; Expires=Wed, 01 Jan 2020 00:00:00 GMT; Secure",
        ],
        "second",
    );
    affinity.observe(&url, &Method::POST, StatusCode::OK, &update);
    let compact = outbound(&affinity, &url.join("responses/compact").unwrap());
    assert_eq!(cookies(&compact), ["__oailb=new", "cf_chl_rc_i=challenge"]);
    assert_eq!(compact[TURN_STATE], "first");
}

#[test]
fn only_the_official_base_can_attach_managed_account_state() {
    let app = tauri::test::mock_app();
    for url in [
        "http://chatgpt.com/backend-api/codex/responses",
        "https://chatgpt.com.example.test/backend-api/codex/responses",
        "https://api.openai.com/v1/responses",
        "https://chatgpt.com:2345/backend-api/codex/responses",
        "https://chatgpt.com/backend-api/codex-other/responses",
    ] {
        let request = OfficialHttpRequest {
            method: &tiny_http::Method::Post,
            url,
            headers: &[],
            body: &[],
        };
        assert!(Affinity::for_request(app.handle(), "a", &request).is_none());
    }
}

#[test]
fn retry_respects_cookies_but_does_not_pin_failed_or_invalid_turn_state() {
    let url = Url::parse(&official_url("responses")).unwrap();
    let affinity = context();
    let error = response(&["__oailb=retry; Path=/; Secure"], "failed");
    affinity.observe(&url, &Method::POST, StatusCode::TOO_MANY_REQUESTS, &error);
    let retry = outbound(&affinity, &url);
    assert_eq!(cookies(&retry), ["__oailb=retry"]);
    assert!(!retry.contains_key(TURN_STATE));
    for state in [" ", &"s".repeat(MAX_STATE_BYTES + 1)] {
        affinity.observe(&url, &Method::POST, StatusCode::OK, &response(&[], state));
        assert!(!outbound(&affinity, &url).contains_key(TURN_STATE));
    }
    affinity.observe(&url, &Method::POST, StatusCode::OK, &response(&[], "good"));
    assert_eq!(outbound(&affinity, &url)[TURN_STATE], "good");
}

#[test]
fn missing_or_ambiguous_turn_metadata_cannot_reuse_state_by_thread_alone() {
    for metadata in [
        "invalid",
        "{}",
        r#"{"thread_id":"thread"}"#,
        r#"{"thread_id":"other","turn_id":"turn"}"#,
        r#"{"turn_id":" "}"#,
    ] {
        let headers = [
            ("thread-id".to_owned(), "thread".to_owned()),
            ("X-Codex-Turn-Metadata".to_owned(), metadata.to_owned()),
        ];
        let request = OfficialHttpRequest {
            method: &tiny_http::Method::Post,
            url: "/responses",
            headers: &headers,
            body: &[],
        };
        assert!(turn_key("a", &request).is_none());
    }
}

#[test]
fn recent_state_is_bounded_and_eviction_does_not_rebind_inflight_requests() {
    let mut entries = VecDeque::new();
    let first: Arc<OnceLock<u8>> = recent(&mut entries, 1, 2);
    let second = recent(&mut entries, 2, 2);
    assert!(Arc::ptr_eq(&first, &recent(&mut entries, 1, 2)));
    let third = recent(&mut entries, 3, 2);
    second.set(42).unwrap();
    assert_eq!(entries.len(), 2);
    assert!(Arc::ptr_eq(&first, &recent(&mut entries, 1, 2)));
    assert!(third.get().is_none());
    assert!(recent(&mut entries, 2, 2).get().is_none());
}

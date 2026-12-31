use super::*;

#[test]
fn opt_in_is_per_provider_reversible_and_never_applied_to_official_relays() {
    let upstream = Mock::new(standard_reply);
    let mut provider = upstream.provider();
    let body = request();
    for setting in [None, Some(true), Some(false), Some(true)] {
        provider.image_upload_enabled = setting;
        send(&provider, &body);
    }
    provider.kind = ProviderKind::OpenAi;
    send(&provider, &body);
    let calls = upstream.calls();
    assert_eq!(calls.len(), 6);
    for index in [0, 3, 5] {
        assert_eq!(first_image(&calls[index]), image(PNG));
    }
    for index in [2, 4] {
        assert_eq!(first_image(&calls[index])["file_id"], "file-1");
    }
}

#[test]
fn simultaneous_requests_wait_for_one_upload() {
    let upstream = Mock::new(|index, call| {
        if call.path.ends_with("/files") {
            thread::sleep(Duration::from_millis(90));
        }
        standard_reply(index, call)
    });
    let provider = upstream.provider();
    // Leave a worker free in tiny_http's four-thread accept pool for keep-alive sockets.
    const REQUESTS: usize = 3;
    let barrier = std::sync::Barrier::new(REQUESTS);
    thread::scope(|scope| {
        for _ in 0..REQUESTS {
            scope.spawn(|| {
                barrier.wait();
                send(&provider, &request());
            });
        }
    });
    let calls = upstream.calls();
    assert_eq!(calls.len(), REQUESTS + 1);
    assert_eq!(calls[0].path, "/v1/files");
    for call in &calls[1..] {
        assert_eq!(call.path, "/v1/responses");
        assert_eq!(first_image(call)["file_id"], "file-0");
    }
}

#[test]
fn restarted_proxy_reuses_only_the_same_profiles_live_reference() {
    const CHILD: &str = "REMOTEAI_IMAGE_CACHE_TEST_FIXTURE";
    if let Some(config) = std::env::var_os(CHILD) {
        let (base, id, directory): (String, String, std::path::PathBuf) =
            serde_json::from_str(config.to_str().unwrap()).unwrap();
        assert!(base.starts_with("http://127.0.0.1:"));
        let _scope = image_upload::RequestScope::enter(Some(directory));
        let mut provider = openai_provider(base);
        provider.id = id;
        provider.kind = ProviderKind::Custom;
        provider.image_upload_enabled = Some(true);
        send(&provider, &request());
        return;
    }
    let upstream = Mock::new(standard_reply);
    let profile = tempfile::tempdir().unwrap();
    let base = format!("{}/v1", upstream.url());
    for id in ["first", "first", "second"] {
        let result = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", thread::current().name().unwrap(), "--nocapture"])
            .env(CHILD, json!([base, id, profile.path()]).to_string())
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
    }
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
    let calls = upstream.calls();
    assert_eq!(first_image(&calls[2])["file_id"], "file-0");
    assert_eq!(first_image(&calls[4])["file_id"], "file-3");
}

#[test]
fn separate_profile_key_path_host_and_project_never_share_references() {
    let first = Mock::new(standard_reply);
    let second = Mock::new(|index, call| {
        if index == 0 {
            reply(200, json!({"id":"file-on-second"}))
        } else {
            standard_reply(index, call)
        }
    });
    let mut provider = first.provider();
    let original = provider.clone();
    let body = request();
    send(&provider, &body);
    provider.id = "separate".into();
    send(&provider, &body);
    provider.api_key = "second-key".into();
    send(&provider, &body);
    provider.base_url = format!("{}/tenant/v1", first.url());
    send(&provider, &body);
    provider.request_options = Some(
        serde_json::from_value(json!({
            "headers":{"OpenAI-Project":"private","X-Region":"test"}
        }))
        .unwrap(),
    );
    let headers = [
        ("authorization".into(), "Bearer private-client-key".into()),
        ("ChatGPT-Account-Id".into(), "private-client-account".into()),
        ("cookie".into(), "private-cookie".into()),
        ("thread-id".into(), "session".into()),
        ("OpenAI-Project".into(), "override".into()),
        ("OpenAI-Organization".into(), "one".into()),
    ];
    assert_eq!(forward(&provider, &body, &headers).0, 200);
    let mut two = headers.clone();
    two[5].1 = "two".into();
    assert_eq!(forward(&provider, &body, &two).0, 200);
    provider.base_url = format!("{}/tenant/v1", second.url());
    assert_eq!(forward(&provider, &body, &two).0, 200);
    send(&original, &body);
    let calls = first.calls();
    assert_eq!(calls.len(), 13);
    for index in (0..12).step_by(2) {
        assert!(calls[index].path.ends_with("/files"));
        assert_eq!(
            first_image(&calls[index + 1])["file_id"],
            format!("file-{index}")
        );
    }
    assert_eq!(first_image(&calls[12])["file_id"], "file-0");
    assert_eq!(first_image(&second.calls()[1])["file_id"], "file-on-second");
    let upload = &calls[8];
    assert_eq!(upload.path, "/tenant/v1/files");
    assert_eq!(upload.header("Authorization"), Some("Bearer second-key"));
    assert_eq!(upload.header("OpenAI-Project"), Some("private"));
    assert_eq!(upload.header("OpenAI-Organization"), Some("one"));
    assert_eq!(upload.header("X-Region"), Some("test"));
    for name in ["cookie", "thread-id", "ChatGPT-Account-Id"] {
        assert_eq!(upload.header(name), None);
    }
}

#[test]
fn header_casing_and_order_do_not_change_identity_but_ambiguous_projects_use_inline_data() {
    let upstream = Mock::new(standard_reply);
    let provider = upstream.provider();
    let mut headers = vec![
        ("OpenAI-Organization".to_owned(), "org".to_owned()),
        ("OpenAI-Project".to_owned(), "project".to_owned()),
    ];
    let body = request();
    assert_eq!(forward(&provider, &body, &headers).0, 200);
    headers.reverse();
    headers[0].0.make_ascii_lowercase();
    assert_eq!(forward(&provider, &body, &headers).0, 200);
    headers.push(("OpenAI-Project".into(), "ambiguous".into()));
    assert_eq!(forward(&provider, &body, &headers).0, 200);
    let calls = upstream.calls();
    assert_eq!(calls.len(), 4);
    assert_eq!(first_image(&calls[1])["file_id"], "file-0");
    assert_eq!(first_image(&calls[2])["file_id"], "file-0");
    assert_eq!(first_image(&calls[3]), image(PNG));
}

#[test]
fn redirect_cannot_move_upload_or_reference_to_another_destination() {
    let other = Mock::new(standard_reply);
    let settings = crate::models::ProxyTransportSettings {
        max_redirects: 5,
        ..Default::default()
    };
    let _policy = transport_settings::RequestScope::enter(settings);
    for redirect_upload in [true, false] {
        let location = other.url();
        let upstream = Mock::new(move |index, call| {
            if call.path.ends_with("/files") == redirect_upload {
                return reply(307, json!({}))
                    .with_header(Header::from_bytes("Location", &*location).unwrap());
            }
            standard_reply(index, call)
        });
        let (status, _) = forward(&upstream.provider(), &request(), &[]);
        assert_eq!(status, if redirect_upload { 200 } else { 307 });
        assert_eq!(upstream.paths(), ["/v1/files", "/v1/responses"]);
        assert!(other.calls().is_empty());
    }
    assert_eq!(transport_settings::current().max_redirects, 5);
}

#[test]
fn opaque_full_url_is_never_guessed_and_compaction_and_non_model_calls_are_unchanged() {
    let upstream = Mock::new(standard_reply);
    let mut provider = upstream.provider();
    let body = request();
    for endpoint in ["/v1/responses/compact", "/v1/images/edits"] {
        let result = forward_provider_request(
            &Method::Post,
            endpoint,
            &[],
            serde_json::to_vec(&body).unwrap(),
            &provider,
        )
        .unwrap();
        assert_eq!(result.status, 200);
    }
    provider.request_options = Some(serde_json::from_value(json!({"useFullUrl":true})).unwrap());
    for path in ["/private/chat", "/v1/responses?tenant=opaque"] {
        provider.base_url = format!("{}{path}", upstream.url());
        send(&provider, &body);
    }
    assert_eq!(
        upstream.paths(),
        [
            "/v1/responses/compact",
            "/v1/images/edits",
            "/private/chat",
            "/v1/responses?tenant=opaque"
        ]
    );
    assert!(upstream
        .calls()
        .iter()
        .all(|call| first_image(call) == image(PNG)));
}

use super::*;

fn aggregate_image(
    app: &tauri::AppHandle<tauri::test::MockRuntime>,
    target: &AggregateTarget,
    expected: u16,
) -> UpstreamPayload {
    let result = forward_aggregate_request(
        app,
        AggregateForwardRequest {
            method: &Method::Post,
            url: "/v1/responses",
            headers: &[],
            body: serde_json::to_vec(&request()).unwrap(),
            session_id: Some("image-failover"),
            target,
        },
    )
    .unwrap();
    assert_eq!(result.status, expected);
    result
}

fn unavailable(index: usize, call: &Call) -> Reply {
    if call.path.ends_with("/files") {
        standard_reply(index, call)
    } else {
        reply(503, json!({"error":{"message":"Unavailable"}}))
    }
}

#[test]
fn failover_uploads_only_to_selected_members_and_keeps_their_references_separate() {
    let first = Mock::new(unavailable);
    let second = Mock::new(|index, call| {
        if index == 0 {
            reply(200, json!({"id":"file-second"}))
        } else {
            standard_reply(index, call)
        }
    });
    let unused = Mock::new(standard_reply);
    let app = breakdown_responsiveness_test_app();
    let mut target = aggregate_test_target(&[&first.url(), &second.url(), &unused.url()]);
    target.config.failover_policy.routing_strategy =
        crate::aggregate_failover::AggregateRoutingStrategy::Priority;
    for member in &mut target.profiles {
        member.image_upload_enabled = Some(true);
        member.api_key = format!("key-{}", member.id);
    }
    read_upstream_payload(aggregate_image(app.handle(), &target, 200));
    aggregate_scheduler::reset(&target.config.id);
    assert_eq!(first.paths(), ["/v1/files", "/v1/responses"]);
    assert_eq!(second.paths(), ["/v1/files", "/v1/responses"]);
    assert!(unused.calls().is_empty());
    assert_eq!(first_image(&first.calls()[1])["file_id"], "file-0");
    assert_eq!(first_image(&second.calls()[1])["file_id"], "file-second");
    assert_eq!(
        first.calls()[0].header("authorization"),
        Some("Bearer key-member-0")
    );
    assert_eq!(
        second.calls()[0].header("authorization"),
        Some("Bearer key-member-1")
    );
}

#[test]
fn a_gateway_error_after_generation_must_not_send_another_member_the_image() {
    let accepted = json!({"error":{"code":"file_expired"},"usage":{"input_tokens":10}});
    let result = accepted.clone();
    let first = Mock::new(move |index, call| {
        if call.path.ends_with("/files") {
            return standard_reply(index, call);
        }
        reply(503, result.clone())
    });
    let second = Mock::new(standard_reply);
    let app = breakdown_responsiveness_test_app();
    let mut target = aggregate_test_target(&[&first.url(), &second.url()]);
    target.config.failover_policy.routing_strategy =
        crate::aggregate_failover::AggregateRoutingStrategy::Priority;
    for member in &mut target.profiles {
        member.image_upload_enabled = Some(true);
    }
    let payload = aggregate_image(app.handle(), &target, 503);
    aggregate_scheduler::reset(&target.config.id);
    assert_eq!(
        read_upstream_payload(payload),
        accepted.to_string().as_bytes()
    );
    assert_eq!(first.paths(), ["/v1/files", "/v1/responses"]);
    assert!(second.calls().is_empty());
}

#[test]
fn switching_to_a_chatgpt_member_preserves_the_original_image_and_login_credentials() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let app = gui_runtime_test_app();
    let paths = resolve_paths(app.handle()).unwrap();
    let first = Mock::new(unavailable);
    let official = Mock::new(standard_reply);
    let _upstream = AggregateOfficialUpstream::set(&official.url());
    assert_eq!(
        official_url("/v1/responses"),
        format!("{}/responses", official.url())
    );
    let mut target = aggregate_official_target(&paths, &AggregateTestServer::status(503));
    target.profiles[0].base_url = first.url();
    target.profiles[0].image_upload_enabled = Some(true);
    let result = aggregate_image(app.handle(), &target, 200);
    assert_eq!(
        result.token_usage_account.as_ref().unwrap().account_email,
        "selected@example.test"
    );
    read_upstream_payload(result);
    aggregate_scheduler::reset(&target.config.id);
    assert_eq!(first.paths(), ["/v1/files", "/v1/responses"]);
    assert_eq!(first_image(&first.calls()[1])["file_id"], "file-0");
    assert_eq!(official.paths(), ["/responses"]);
    let sent = &official.calls()[0];
    assert_eq!(first_image(sent), image(PNG));
    assert_eq!(
        sent.header("authorization"),
        Some("Bearer test-token-selected@example.test")
    );
    assert_eq!(sent.header("chatgpt-account-id"), Some("test-workspace"));
}

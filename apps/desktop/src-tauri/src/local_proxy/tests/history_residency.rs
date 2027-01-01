fn history_retained_body_bytes(id: &str) -> usize {
    proxy_sessions().lock().unwrap()[id]
        .requests
        .iter()
        .flat_map(|request| [&request.conversation, &request.response])
        .flatten()
        .map(|body| body.capacity())
        .sum()
}

#[test]
fn history_completed_requests_release_bodies_after_commit() {
    const COUNT: u64 = 16;
    let fixture = HistoryQueueFixture::new();
    let headers = [("thread-id".to_owned(), fixture.id.clone())];
    let input = json!([{"role": "user", "content": "x".repeat(1024 * 1024)}]);
    let body = serde_json::to_vec(&json!({"stream": true, "input": input})).unwrap();
    for _ in 0..COUNT {
        let guard = begin_proxy_session_request(&headers, None, &body, None);
        history_queue_stream(&guard)
            .read_to_end(&mut Vec::new())
            .unwrap();
        drop(guard);
        fixture.writer.flush(Duration::from_secs(10)).unwrap();
    }
    let retained = history_retained_body_bytes(&fixture.id);
    eprintln!("completed_requests={COUNT} retained_body_bytes={retained}");
    assert_eq!(
        retained, 0,
        "completed history must not accumulate payloads in RAM"
    );
    let summary = proxy_session_request_view(&fixture.id, ProxyHistoryView::Summary).unwrap();
    assert_eq!(summary.len(), COUNT as usize);
    assert!(summary.iter().all(|row| row.response_time_ms.is_some()));
    let first = proxy_session_request_view(&fixture.id, ProxyHistoryView::Request(1)).unwrap();
    assert_eq!(first.len(), 1);
    assert_eq!(
        first[0].conversation,
        Some(serde_json::to_string_pretty(&input).unwrap())
    );
    assert_eq!(first[0].response.as_deref(), Some("hello"));
    assert_eq!(history_retained_body_bytes(&fixture.id), 0);
}

#[test]
fn history_active_and_uncommitted_bodies_remain_readable_during_slow_storage() {
    let fixture = HistoryQueueFixture::new();
    let headers = [("thread-id".to_owned(), fixture.id.clone())];
    let guard = begin_proxy_session_request(&headers, None, br#"{"input":"in flight"}"#, None);
    fixture.writer.flush(Duration::from_secs(5)).unwrap();
    assert!(history_retained_body_bytes(&fixture.id) > 0);
    let connection = fixture.store.connection.lock().unwrap();
    history_queue_stream(&guard)
        .read_to_end(&mut Vec::new())
        .unwrap();
    drop(guard);
    let live = proxy_sessions().lock().unwrap()[&fixture.id]
        .live_view(ProxyHistoryView::Request(1))
        .unwrap();
    let saving = capture_proxy_history_snapshot(&fixture.id, Some(1))
        .unwrap()
        .unwrap()
        .request
        .unwrap();
    assert!(Arc::ptr_eq(
        live[0].conversation.as_ref().unwrap(),
        saving.conversation.as_ref().unwrap()
    ));
    assert!(Arc::ptr_eq(
        live[0].response.as_ref().unwrap(),
        saving.response.as_ref().unwrap()
    ));
    assert_eq!(live[0].conversation.as_deref().unwrap(), r#""in flight""#);
    assert_eq!(live[0].response.as_deref().unwrap(), "hello");
    drop(connection);
    fixture.writer.flush(Duration::from_secs(5)).unwrap();
    assert_eq!(history_retained_body_bytes(&fixture.id), 0);
    let saved = fixture.store.requests(&fixture.id).unwrap();
    assert_eq!(saved[0].conversation, live[0].conversation);
    assert_eq!(saved[0].response, live[0].response);
}

#[test]
fn history_late_stream_and_usage_merge_with_saved_input_without_rewriting_clean_rows() {
    let fixture = HistoryQueueFixture::new();
    let headers = [("thread-id".to_owned(), fixture.id.clone())];
    let guard = begin_proxy_session_request(&headers, None, br#"{"input":"original"}"#, None);
    let mut reader = history_queue_stream(&guard);
    drop(guard);
    fixture.writer.flush(Duration::from_secs(5)).unwrap();
    assert_eq!(history_retained_body_bytes(&fixture.id), 0);
    reader.read_to_end(&mut Vec::new()).unwrap();
    drop(reader);
    fixture.writer.flush(Duration::from_secs(5)).unwrap();
    update_proxy_session_request_usage(
        Some(&fixture.id),
        Some(1),
        &TokenUsageValues {
            total_tokens: Some(71),
            ..Default::default()
        },
    );
    fixture.writer.flush(Duration::from_secs(5)).unwrap();
    fixture
        .store
        .connection
        .lock()
        .unwrap()
        .execute_batch(
            "CREATE TRIGGER prevent_rewrite BEFORE UPDATE ON requests
         BEGIN SELECT RAISE(ABORT, 'clean history was rewritten'); END;",
        )
        .unwrap();
    history_persistence::save(&fixture.store, &history_writer::Work::Rescan).unwrap();
    fixture.writer.enqueue(&fixture.id, Some(1)).unwrap();
    fixture.writer.flush(Duration::from_secs(5)).unwrap();
    let legacy = list_proxy_session_requests_blocking(&fixture.id).unwrap();
    assert_eq!(legacy[0].total_tokens, Some(71));
    assert_eq!(legacy[0].conversation.as_deref(), Some(r#""original""#));
    assert_eq!(legacy[0].response.as_deref(), Some("hello"));
    assert_eq!(history_retained_body_bytes(&fixture.id), 0);
}

#[test]
fn history_late_empty_response_does_not_revive_the_previous_text() {
    let fixture = HistoryQueueFixture::new();
    cleanup_finished_request(&fixture);
    let view = || proxy_session_request_view(&fixture.id, ProxyHistoryView::Request(1)).unwrap();
    let before = view().remove(0);
    assert!(before.conversation.is_some() && before.response.is_some());
    proxy_sessions()
        .lock()
        .unwrap()
        .get_mut(&fixture.id)
        .unwrap()
        .request_mut(1)
        .unwrap()
        .replace_response(CapturedConversation::default(), false);
    let pending = view().remove(0);
    assert_eq!(pending.conversation, before.conversation);
    assert!(pending.response.is_none());
    fixture.writer.enqueue(&fixture.id, Some(1)).unwrap();
    fixture.writer.flush(Duration::from_secs(5)).unwrap();
    let saved = view().remove(0);
    assert_eq!(saved.conversation, before.conversation);
    assert!(saved.response.is_none());
    assert_eq!(history_retained_body_bytes(&fixture.id), 0);
}

#[test]
fn history_cleared_requests_ignore_late_response_bodies() {
    let fixture = HistoryQueueFixture::new();
    let guard = fixture.begin().unwrap();
    let mut delayed = history_queue_stream(&guard);
    drop(guard);
    fixture.writer.flush(Duration::from_secs(5)).unwrap();
    let scan = fixture.scan_history().unwrap();
    let outcome = fixture
        .clean_history(history_cleanup::Request {
            scan_id: scan.scan_id,
            permanent: false,
        })
        .unwrap();
    assert_eq!(outcome.cleaned, 1);
    delayed.read_to_end(&mut Vec::new()).unwrap();
    drop(delayed);
    fixture.writer.flush(Duration::from_secs(5)).unwrap();
    assert_eq!(history_retained_body_bytes(&fixture.id), 0);
    assert!(fixture.store.requests(&fixture.id).unwrap().is_empty());
}

#[test]
fn history_failed_and_outdated_writes_do_not_release_the_newer_response() {
    let fixture = HistoryQueueFixture::new();
    let mut initial = history_test_snapshot(history_test_request(1));
    initial.session.id = fixture.id.clone();
    initial.session.active_requests = 0;
    initial.session.requests.push_back(initial.request.unwrap());
    proxy_sessions()
        .lock()
        .unwrap()
        .insert(fixture.id.clone(), initial.session);
    let store = &fixture.store;
    let snapshot = || capture_proxy_history_snapshot(&fixture.id, Some(1));
    let execute = |sql| store.connection.lock().unwrap().execute_batch(sql).unwrap();
    execute(
        "CREATE TRIGGER fail_save BEFORE INSERT ON requests
             BEGIN SELECT RAISE(ABORT, 'controlled failure'); END;",
    );
    assert!(store.save_with(snapshot).is_err());
    assert!(history_retained_body_bytes(&fixture.id) > 0);
    execute("DROP TRIGGER fail_save");
    store
        .save_with(|| {
            let earlier = snapshot()?;
            let mut sessions = proxy_sessions().lock().unwrap();
            let row = sessions
                .get_mut(&fixture.id)
                .unwrap()
                .request_mut(1)
                .unwrap();
            row.replace_response(
                CapturedConversation {
                    text: Some("later".to_owned()),
                    ..Default::default()
                },
                false,
            );
            Ok(earlier)
        })
        .unwrap();
    assert!(history_retained_body_bytes(&fixture.id) > 0);
    let pending = proxy_session_request_view(&fixture.id, ProxyHistoryView::Request(1)).unwrap();
    assert_eq!(pending[0].response.as_deref(), Some("later"));
    fixture.writer.enqueue(&fixture.id, Some(1)).unwrap();
    fixture.writer.flush(Duration::from_secs(5)).unwrap();
    assert_eq!(history_retained_body_bytes(&fixture.id), 0);
    let saved = store.requests(&fixture.id).unwrap();
    assert_eq!(saved[0].response.as_deref(), pending[0].response.as_ref());
    assert_eq!(
        saved[0].conversation.as_deref(),
        pending[0].conversation.as_ref()
    );
}

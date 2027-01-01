impl HistoryQueueFixture {
    fn scan_history(&self) -> Result<history_cleanup::Scan, crate::storage_cleanup::Error> {
        history_cleanup::scan(&self.cleanup, &self.directory.0)
    }

    fn clean_history(
        &self,
        request: history_cleanup::Request,
    ) -> Result<history_cleanup::Outcome, crate::storage_cleanup::Error> {
        history_cleanup::clean(
            &self.cleanup,
            &self.directory.0,
            request,
            || Ok(&self.store),
        )
    }
}

fn cleanup_finished_request(fixture: &HistoryQueueFixture) {
    let body = serde_json::to_vec(&json!({ "input": "private".repeat(25_000) })).unwrap();
    let guard = begin_proxy_session_request(
        &[("thread-id".to_owned(), fixture.id.clone())],
        None,
        &body,
        None,
    );
    let _payload = attach_first_response_capture(
        attach_conversation_response_capture(
            json_payload(201, json!({"data":"secret"})),
            Some(&guard),
        ),
        Some(&guard),
    );
    {
        let mut registry = proxy_sessions().lock().unwrap();
        let session = registry.get_mut(&fixture.id).unwrap();
        session.token_totals.total_tokens = 321;
        session.token_totals.estimated_cost_usd = Some(0.75);
        session.requests.back_mut().unwrap().usage = Some(TokenUsageValues {
            input_tokens: Some(300),
            output_tokens: Some(21),
            ..Default::default()
        });
    }
    drop(guard);
    fixture.writer.flush(Duration::from_secs(5)).unwrap();
}

#[test]
fn history_cleanup_clears_only_payloads_hides_sessions_and_survives_restart_and_delayed_writes() {
    let fixture = HistoryQueueFixture::new();
    cleanup_finished_request(&fixture);
    let store = &fixture.store;
    assert!(session_http::load(&fixture.id, 1).is_ok());
    let scan = fixture.scan_history().unwrap();
    assert_eq!((scan.visible, scan.hidden, scan.active), (1, 0, 0));
    assert!(scan.bytes > 100_000);
    let request: history_cleanup::Request =
        serde_json::from_value(json!({"scanId":scan.scan_id})).unwrap();
    assert!(!request.permanent);
    let result = fixture.clean_history(request).unwrap();
    assert_eq!((result.cleaned, result.skipped, result.failed), (1, 0, 0));
    assert!(!result.maintenance_failed);
    assert!(result.freed_bytes > 100_000);
    assert!(store.requests(&fixture.id).unwrap().is_empty());
    assert!(session_http::load(&fixture.id, 1).is_err());
    let cleared: bool = store.connection.lock().unwrap().query_row(
        "SELECT header_snapshot IS NULL FROM requests WHERE session_id=?1 AND request_id=1",
        [&fixture.id], |row| row.get(0),
    ).unwrap();
    assert!(cleared);
    for view in [ProxyHistoryView::Summary, ProxyHistoryView::Request(1)] {
        assert!(store
            .read_requests(&fixture.id, false, view)
            .unwrap()
            .is_empty());
        assert!(proxy_session_request_view(&fixture.id, view)
            .unwrap()
            .is_empty());
    }
    assert!(list_proxy_session_requests_blocking(&fixture.id)
        .unwrap()
        .is_empty());
    assert_eq!(
        proxy_sessions().lock().unwrap()[&fixture.id].visible_requests(),
        0
    );
    let memory = capture_proxy_history_snapshot(&fixture.id, Some(1))
        .unwrap()
        .unwrap();
    assert!(memory.request.is_none());
    fixture.writer.enqueue(&fixture.id, Some(1)).unwrap();
    fixture.writer.flush(Duration::from_secs(5)).unwrap();
    let reopened = ProxyHistoryStore::open(&fixture.directory.0).unwrap();
    assert!(reopened.requests(&fixture.id).unwrap().is_empty());
    let metadata = reopened.sessions().unwrap().remove(0);
    assert_eq!(metadata.visible_requests(), 0);
    assert_eq!(metadata.token_totals.total_tokens, 321);
    assert_eq!(metadata.token_totals.estimated_cost_usd, Some(0.75));
    let hidden = reopened
        .read_requests(&fixture.id, true, ProxyHistoryView::Full)
        .unwrap()
        .remove(0);
    assert!(hidden.conversation.is_none() && hidden.response.is_none());
    assert_eq!(hidden.usage.unwrap().output_tokens, Some(21));
    assert_eq!(hidden.status_code, Some(201));
    assert!(hidden.response_time_ms.is_some());
    drop(reopened);
    cleanup_finished_request(&fixture);
    let visible = store.requests(&fixture.id).unwrap();
    assert_eq!(visible.len(), 1);
    assert_eq!(visible[0].id, 2);
    assert!(visible[0].response.as_deref().unwrap().contains("secret"));
    assert_eq!(store.sessions().unwrap()[0].visible_requests(), 1);
    let shown = list_proxy_session_requests_blocking(&fixture.id).unwrap();
    assert_eq!(shown.len(), 1);
    assert_eq!(shown[0].id, 2);
}

#[test]
fn history_cleanup_permanent_removes_previously_hidden_records_and_exclusive_attachments() {
    let fixture = HistoryQueueFixture::new();
    cleanup_finished_request(&fixture);
    let store = &fixture.store;
    let image = "data:image/png;base64,iVBORw0KGgo=";
    let id = conversation_attachment_cache()
        .lock()
        .unwrap()
        .insert(image.into());
    store.save_attachment(&id, image).unwrap();
    let mut saved = capture_proxy_history_snapshot(&fixture.id, Some(1))
        .unwrap()
        .unwrap();
    saved
        .request
        .as_mut()
        .unwrap()
        .input_attachments
        .push(ProxyConversationAttachment { id: id.clone() });
    store.save_with(|| Ok(Some(saved))).unwrap();
    for permanent in [false, true] {
        let scan = fixture.scan_history().unwrap();
        if permanent {
            assert_eq!((scan.visible, scan.hidden), (0, 1));
            assert_eq!(store.attachment(&id).unwrap().as_deref(), Some(image));
        }
        let result = fixture
            .clean_history(history_cleanup::Request {
                scan_id: scan.scan_id,
                permanent,
            })
            .unwrap();
        assert_eq!(result.cleaned, 1);
        assert!(!result.maintenance_failed);
    }
    fixture.writer.enqueue(&fixture.id, Some(1)).unwrap();
    fixture.writer.flush(Duration::from_secs(5)).unwrap();
    assert!(!proxy_sessions().lock().unwrap().contains_key(&fixture.id));
    assert!(store.sessions().unwrap().is_empty());
    assert!(store
        .read_requests(&fixture.id, true, ProxyHistoryView::Full)
        .unwrap()
        .is_empty());
    assert!(store.attachment(&id).unwrap().is_none());
    assert!(!store.image_path(&id, "image/png").unwrap().exists());
    assert!(!conversation_attachment_cache()
        .lock()
        .unwrap()
        .entries
        .iter()
        .any(|entry| entry.0 == id));
}

#[test]
fn history_cleanup_never_replays_or_removes_live_changed_or_new_requests() {
    let fixture = HistoryQueueFixture::new();
    let store = &fixture.store;
    cleanup_finished_request(&fixture);
    let first = fixture.scan_history().unwrap();
    let request = || history_cleanup::Request {
        scan_id: first.scan_id.clone(),
        permanent: true,
    };
    let guard = fixture.begin().unwrap();
    let result = fixture.clean_history(request()).unwrap();
    assert_eq!((result.cleaned, result.skipped), (0, 1));
    assert!(matches!(
        fixture.clean_history(request()),
        Err(crate::storage_cleanup::Error::Expired)
    ));
    fixture.writer.flush(Duration::from_secs(5)).unwrap();
    let active = fixture.scan_history().unwrap();
    assert_eq!((active.visible, active.active), (0, 1));
    drop(guard);
    fixture.writer.flush(Duration::from_secs(5)).unwrap();
    let old = fixture.scan_history().unwrap();
    let newer = fixture.scan_history().unwrap();
    assert!(fixture
        .clean_history(history_cleanup::Request {
            scan_id: old.scan_id,
            permanent: true,
        })
        .is_err());
    cleanup_finished_request(&fixture);
    let result = fixture
        .clean_history(history_cleanup::Request {
            scan_id: newer.scan_id,
            permanent: false,
        })
        .unwrap();
    assert_eq!((result.skipped, result.cleaned), (1, 0));
    assert_eq!(store.requests(&fixture.id).unwrap().len(), 3);
    assert!(serde_json::from_value::<history_cleanup::Request>(
        json!({"scanId":"wrong","path":"arbitrary","permanent":true})
    )
    .is_err());
}

#[test]
fn history_cleanup_migrates_v1_without_losing_old_rows() {
    let directory = HistoryTestDirectory::new();
    fs::create_dir_all(&directory.0).unwrap();
    let db = Connection::open(directory.0.join("history.sqlite3")).unwrap();
    db.execute_batch(
        "PRAGMA user_version=1;
        CREATE TABLE requests(session_id TEXT NOT NULL, request_id INTEGER NOT NULL,
        content TEXT NOT NULL, finished INTEGER NOT NULL, interrupted INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(session_id, request_id))",
    )
    .unwrap();
    db.execute(
        "INSERT INTO requests VALUES('original',1,?1,1,0)",
        params![serde_json::to_string(&history_test_request(1)).unwrap()],
    )
    .unwrap();
    drop(db);
    for _ in 0..2 {
        let store = ProxyHistoryStore::open(&directory.0).unwrap();
        let saved = store.requests("original").unwrap();
        assert_eq!(saved[0].conversation.as_deref().unwrap(), "画一个太阳");
        assert_eq!(saved[0].response.as_deref().unwrap(), "已生成 🌞");
    }
}

#[test]
fn history_cleanup_does_not_create_a_missing_database_or_accept_a_directory() {
    let directory = HistoryTestDirectory::new();
    let state = history_cleanup::State::default();
    let scan = history_cleanup::scan(&state, &directory.0).unwrap();
    assert_eq!((scan.bytes, scan.visible, scan.hidden), (0, 0, 0));
    assert!(!directory.0.exists());
    fs::create_dir_all(directory.0.join("history.sqlite3")).unwrap();
    assert!(history_cleanup::scan(&state, &directory.0).is_err());
}

#[test]
fn history_cleanup_scanning_cold_history_is_read_only_and_does_not_open_a_writer() {
    let directory = HistoryTestDirectory::new();
    fs::create_dir_all(&directory.0).unwrap();
    let path = directory.0.join("history.sqlite3");
    let db = Connection::open(&path).unwrap();
    db.execute_batch(
        "CREATE TABLE sessions(id TEXT PRIMARY KEY, metadata TEXT NOT NULL);
        INSERT INTO sessions VALUES('cold','{\"request_count\":1}');",
    )
    .unwrap();
    drop(db);
    let before = fs::read(&path).unwrap();
    let state = history_cleanup::State::default();
    let scan = history_cleanup::scan(&state, &directory.0).unwrap();
    assert_eq!((scan.visible, scan.hidden, scan.active), (1, 0, 0));
    let invalid = history_cleanup::Request {
        scan_id: "invalid".into(),
        permanent: true,
    };
    assert!(matches!(
        history_cleanup::clean(&state, &directory.0, invalid, || panic!(
            "unconfirmed operation"
        )),
        Err(crate::storage_cleanup::Error::Expired)
    ));
    assert!(!directory.0.join("attachments").exists());
    assert_eq!(fs::read(path).unwrap(), before);
}

#[test]
fn history_views_only_return_the_selected_payload_and_support_legacy_callers() {
    let fixture = HistoryQueueFixture::new();
    cleanup_finished_request(&fixture);
    cleanup_finished_request(&fixture);
    let store = &fixture.store;
    let summary: ProxyHistoryView = serde_json::from_value(json!("summary")).unwrap();
    let request: ProxyHistoryView = serde_json::from_value(json!({"request":1})).unwrap();
    let stored = store.read_requests(&fixture.id, false, summary).unwrap();
    let current = proxy_session_request_view(&fixture.id, summary).unwrap();
    assert_eq!((stored.len(), current.len()), (2, 2));
    assert!(stored
        .iter()
        .all(|item| item.conversation.is_none() && item.response.is_none()));
    assert!(current
        .iter()
        .all(|item| item.conversation.is_none() && item.response.is_none()));
    assert_eq!(stored[0].status_code, Some(201));
    assert_eq!(current[0].output_tokens, Some(21));
    let selected = store.read_requests(&fixture.id, false, request).unwrap();
    assert_eq!(selected.len(), 1);
    assert_eq!(selected[0].id, 1);
    let displayed = proxy_session_request_view(&fixture.id, request).unwrap();
    assert_eq!(displayed.len(), 1);
    assert_eq!(displayed[0].response.as_ref(), selected[0].response.as_deref());
    assert_eq!(displayed[0].conversation.as_ref(), selected[0].conversation.as_deref());
    let legacy = list_proxy_session_requests_blocking(&fixture.id).unwrap();
    assert_eq!(legacy.len(), 2);
    assert!(legacy
        .iter()
        .all(|item| item.conversation.is_some() && item.response.is_some()));
    let mut sessions = proxy_sessions().lock().unwrap();
    let session = sessions.get_mut(&fixture.id).unwrap();
    let live = session.live_view(summary).unwrap();
    assert_eq!((live[0].id, live[1].id), (2, 1));
    // A session restored after restart may have only the newest request in memory.
    session.requests.pop_front();
    assert!(session.live_view(summary).is_none());
    assert!(session.live_view(request).is_none());
    session.deleted_through = 1;
    assert!(session.live_view(request).unwrap().is_empty());
    assert_eq!(session.live_view(summary).unwrap().len(), 1);
}

#[test]
fn history_cleanup_rolls_back_both_payload_and_marker_on_failure() {
    let fixture = HistoryQueueFixture::new();
    cleanup_finished_request(&fixture);
    let store = &fixture.store;
    let scan = fixture.scan_history().unwrap();
    store
        .connection
        .lock()
        .unwrap()
        .execute_batch(
            "CREATE TRIGGER fail_cleanup BEFORE UPDATE OF metadata ON sessions
         BEGIN SELECT RAISE(ABORT, 'controlled failure'); END;",
        )
        .unwrap();
    let result = fixture
        .clean_history(history_cleanup::Request {
            scan_id: scan.scan_id,
            permanent: false,
        })
        .unwrap();
    assert_eq!(
        (result.cleaned, result.failed, result.freed_bytes),
        (0, 1, 0)
    );
    assert_eq!(store.sessions().unwrap()[0].visible_requests(), 1);
    let saved = store.requests(&fixture.id).unwrap().remove(0);
    assert!(saved.conversation.is_some() && saved.response.is_some());
    let shown = list_proxy_session_requests_blocking(&fixture.id).unwrap();
    assert!(shown[0].conversation.is_some() && shown[0].response.is_some());
}

#[test]
fn history_cleanup_defers_pruning_and_preserves_images_referenced_after_scan() {
    let fixture = HistoryQueueFixture::new();
    cleanup_finished_request(&fixture);
    let store = &fixture.store;
    let keep = "https://example.test/shared.png";
    let remove = "https://example.test/exclusive.png";
    let keep_id = format!("{:x}", Sha256::digest(keep.as_bytes()));
    let remove_id = format!("{:x}", Sha256::digest(remove.as_bytes()));
    store.save_attachment(&keep_id, keep).unwrap();
    store.save_attachment(&remove_id, remove).unwrap();
    let mut first = capture_proxy_history_snapshot(&fixture.id, Some(1))
        .unwrap()
        .unwrap();
    for id in [&keep_id, &remove_id] {
        first
            .request
            .as_mut()
            .unwrap()
            .output_attachments
            .push(ProxyConversationAttachment { id: id.clone() });
    }
    store.save_with(|| Ok(Some(first))).unwrap();
    let scan = fixture.scan_history().unwrap();
    let lease = fixture.writer.enter().unwrap();
    let result = fixture
        .clean_history(history_cleanup::Request {
            scan_id: scan.scan_id,
            permanent: true,
        })
        .unwrap();
    assert_eq!(result.cleaned, 1);
    assert!(result.attachments_pending);
    assert_eq!(
        store.attachment(&remove_id).unwrap().as_deref(),
        Some(remove)
    );
    let mut other = history_test_request(1);
    other.input_attachments.push(ProxyConversationAttachment {
        id: keep_id.clone(),
    });
    store
        .save_with(|| Ok(Some(history_test_snapshot(other))))
        .unwrap();
    drop(lease);
    fixture.writer.close(Duration::from_secs(5)).unwrap();
    assert!(store.attachment(&remove_id).unwrap().is_none());
    assert_eq!(store.attachment(&keep_id).unwrap().as_deref(), Some(keep));
    assert_eq!(store.sessions().unwrap()[0].id, "history-session");
}

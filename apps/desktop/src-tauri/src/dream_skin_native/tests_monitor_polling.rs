use super::*;

fn target_request(server: &tiny_http::Server) -> tiny_http::Request {
    let request = server
        .recv_timeout(Duration::from_secs(5))
        .unwrap()
        .expect("missing target list request");
    assert_eq!(request.method(), &tiny_http::Method::Get);
    assert_eq!(request.url(), "/json/list");
    request
}

#[test]
fn target_discovery_reuses_tcp_but_reads_fresh_targets_per_port() {
    let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
    let other = tiny_http::Server::http("127.0.0.1:0").unwrap();
    let port = server.server_addr().to_ip().unwrap().port();
    let other_port = other.server_addr().to_ip().unwrap().port();
    let worker = thread::spawn(move || {
        let mut addresses = Vec::new();
        for (endpoint, id) in [(&server, "first"), (&other, "other"), (&server, "latest")] {
            let request = target_request(endpoint);
            addresses.push(*request.remote_addr().unwrap());
            let port = endpoint.server_addr().to_ip().unwrap().port();
            let targets = json!([{
                "id": id,
                "type": "page",
                "url": "app://-/index.html",
                "webSocketDebuggerUrl": format!("ws://127.0.0.1:{port}/devtools/page/{id}")
            }]);
            request
                .respond(tiny_http::Response::from_string(targets.to_string()))
                .unwrap();
        }
        assert_eq!(addresses[0], addresses[2]);
    });

    for (endpoint, id) in [(port, "first"), (other_port, "other"), (port, "latest")] {
        let targets = list_targets(endpoint).unwrap();
        assert_eq!(targets.len(), 1);
        assert_eq!(targets[0].id, id);
    }
    worker.join().unwrap();
}

#[test]
fn polling_backs_off_until_a_wake_or_success_and_retains_in_flight_notifications() {
    let (control, requests) = MonitorControl::channel();
    let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
    let mut state = NativeSessionState {
        port: Some(server.server_addr().to_ip().unwrap().port()),
        ..NativeSessionState::default()
    };
    let worker = thread::spawn(move || {
        for index in 0..10 {
            let request = target_request(&server);
            if index == 4 {
                control.notify();
                control.notify();
            }
            let status = if matches!(index, 7 | 9) { 200 } else { 503 };
            request
                .respond(tiny_http::Response::from_string("[]").with_status_code(status))
                .unwrap();
        }
    });
    let mut monitor = RendererMonitorState::default();
    let paths = RuntimePaths {
        bundled_root: PathBuf::new(),
    };
    for seconds in [1, 2, 4, 8, 8] {
        let delay = monitor.poll(&paths, Some(&state), false);
        assert_eq!(delay, Duration::from_secs(seconds));
    }
    requests.try_recv().unwrap();
    assert_eq!(requests.try_recv(), Err(mpsc::TryRecvError::Empty));
    assert_eq!(
        monitor.poll(&paths, Some(&state), true),
        MONITOR_FIRST_RETRY
    );
    assert_eq!(
        monitor.poll(&paths, Some(&state), false),
        Duration::from_secs(2)
    );
    assert_eq!(
        monitor.poll(&paths, Some(&state), false),
        RENDERER_SYNC_INTERVAL
    );
    assert_eq!(
        monitor.poll(&paths, Some(&state), false),
        MONITOR_FIRST_RETRY
    );
    state.session = NativeRuntimeStatus::Starting;
    assert_eq!(
        monitor.poll(&paths, Some(&state), false),
        MONITOR_START_INTERVAL
    );
    state.port = None;
    assert_eq!(
        monitor.poll(&paths, Some(&state), false),
        MONITOR_IDLE_INTERVAL
    );
    worker.join().unwrap();
}

#[test]
fn unavailable_session_retries_without_forgetting_the_last_launch() {
    let directory = tempfile::tempdir().unwrap();
    let file = directory
        .path()
        .canonicalize()
        .unwrap()
        .join("session.json");
    let paths = RuntimePaths {
        bundled_root: PathBuf::new(),
    };
    let mut monitor = RendererMonitorState {
        last_port: Some(DEFAULT_CDP_PORT),
        launch_id: "current".into(),
        ..Default::default()
    };
    let mut poll = |woken| monitor.poll(&paths, read_session_file(&file).as_ref(), woken);
    assert_eq!(poll(false), MONITOR_FIRST_RETRY);
    fs::write(&file, "{").unwrap();
    assert_eq!(poll(false), Duration::from_secs(2));
    assert_eq!(poll(true), MONITOR_FIRST_RETRY);
    assert_eq!(monitor.last_port, Some(DEFAULT_CDP_PORT));
    assert_eq!(monitor.launch_id, "current");

    write_json(&file, &NativeSessionState::default()).unwrap();
    assert_eq!(
        monitor.poll(&paths, read_session_file(&file).as_ref(), false),
        MONITOR_IDLE_INTERVAL
    );
    assert_eq!(monitor.last_port, None);
}

#[test]
fn session_replacement_keeps_a_complete_snapshot_visible_to_readers() {
    let directory = tempfile::tempdir().unwrap();
    let file = directory
        .path()
        .canonicalize()
        .unwrap()
        .join("session.json");
    let mut state = NativeSessionState {
        port: Some(DEFAULT_CDP_PORT),
        session: NativeRuntimeStatus::Starting,
        ..Default::default()
    };
    write_json(&file, &state).unwrap();
    thread::scope(|scope| {
        let writer = scope.spawn(|| {
            for index in 0..32 {
                state.session = if index % 2 == 0 {
                    NativeRuntimeStatus::Starting
                } else {
                    NativeRuntimeStatus::Active
                };
                write_json(&file, &state).unwrap();
            }
        });
        while !writer.is_finished() {
            assert_eq!(
                read_session_file(&file).unwrap().port,
                Some(DEFAULT_CDP_PORT)
            );
        }
    });
    assert_eq!(
        read_session_file(&file).unwrap().session,
        NativeRuntimeStatus::Active
    );
}

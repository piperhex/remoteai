use super::*;
use crate::remote_chat::client_runtime::{self, Lifecycle};
use std::sync::{atomic::AtomicUsize, Condvar, Mutex as StdMutex};

fn lifecycle(config: Config, cancelled: bool) -> (watch::Sender<Option<Config>>, Lifecycle) {
    let (configs, receiver) = watch::channel(Some(config));
    (
        configs,
        Lifecycle {
            configs: receiver,
            cancelled: Arc::new(AtomicBool::new(cancelled)),
            traversal_authority: Arc::default(),
            bulk_events: None,
            port_streams: Arc::default(),
        },
    )
}

fn loopback_config(address: SocketAddr) -> Config {
    Config {
        websocket_url: format!("ws://{address}/device-chat"),
        access_token: "fixture".into(),
        device_id: "this-pc".into(),
        owner: "\"owner\"".into(),
    }
}

fn file_request() -> FileOpenRequest {
    FileOpenRequest {
        client_id: uuid::Uuid::new_v4().to_string(),
        session_id: uuid::Uuid::new_v4().to_string(),
        ticket: uuid::Uuid::new_v4().to_string(),
        bulk_events: None,
    }
}

#[test]
fn cancelled_chat_and_file_workers_do_not_dial() {
    for file in [false, true] {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let address = listener.local_addr().unwrap();
        let done = Arc::new(AtomicBool::new(false));
        let stopping = done.clone();
        let server = thread::spawn(move || {
            while !stopping.load(Ordering::Acquire) {
                if let Ok((stream, _)) = listener.accept() {
                    stream
                        .set_read_timeout(Some(Duration::from_secs(2)))
                        .unwrap();
                    let _socket = tungstenite::accept(stream);
                    return true;
                }
                thread::sleep(Duration::from_millis(5));
            }
            false
        });
        let (_configs, life) = lifecycle(loopback_config(address), true);
        let (_sender, commands) = mpsc::channel(8);
        let events = Channel::new(|_| Ok(()));
        if file {
            client_runtime::run_file(file_request(), events, commands, life);
        } else {
            let mut request = request();
            request.identity.base_url = format!("http://{address}");
            client_runtime::run(request, events, commands, life);
        }
        done.store(true, Ordering::Release);
        assert!(!server.join().unwrap(), "file={file}");
    }
}

#[test]
fn file_worker_does_not_authenticate_after_account_changes_during_dial() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let config = loopback_config(listener.local_addr().unwrap());
    let (configs, life) = lifecycle(config.clone(), false);
    let server = thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        let mut socket = tungstenite::accept_hdr(
            stream,
            #[allow(
                clippy::result_large_err,
                reason = "Tungstenite handshake callback requires its HTTP response error."
            )]
            move |_: &tungstenite::handshake::server::Request, response| {
                configs.send_replace(Some(Config {
                    owner: "different-account".into(),
                    ..config.clone()
                }));
                Ok(response)
            },
        )
        .unwrap();
        socket.read().is_ok()
    });
    let (_sender, commands) = mpsc::channel(8);
    client_runtime::run_file(file_request(), Channel::new(|_| Ok(())), commands, life);
    assert!(
        !server.join().unwrap(),
        "stale file capability crossed the socket"
    );
}

#[tokio::test]
async fn closing_or_replacing_clients_cannot_bypass_live_worker_capacity() {
    for replace in [false, true] {
        let connections = Arc::new(Mutex::new(ClientConnections::default()));
        let gate = Arc::new((StdMutex::new(false), Condvar::new()));
        let finished = Arc::new(AtomicUsize::new(0));
        let mut accepted = 0;
        for index in 0..MAX_CLIENT_CONNECTIONS * 2 {
            let id = if replace {
                "same".into()
            } else {
                index.to_string()
            };
            let (handle, receiver) = connection_handle();
            let worker_gate = gate.clone();
            let worker_finished = finished.clone();
            let result = spawn_worker(connections.clone(), id.clone(), handle, move || {
                let (lock, changed) = &*worker_gate;
                let _released = changed
                    .wait_while(lock.lock().unwrap(), |open| !*open)
                    .unwrap();
                drop(receiver);
                worker_finished.fetch_add(1, Ordering::Release);
            })
            .await;
            accepted += usize::from(result.is_ok());
            if !replace {
                connections.lock().await.close(&id);
            }
        }
        // Always release the bounded fixture, including when the pre-fix assertion fails.
        *gate.0.lock().unwrap() = true;
        gate.1.notify_all();
        tokio::time::timeout(Duration::from_secs(5), async {
            while finished.load(Ordering::Acquire) != accepted
                || connections.lock().await.workers.available_permits() != MAX_CLIENT_CONNECTIONS
            {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap();
        assert!(connections.lock().await.handles.is_empty());
        assert_eq!(accepted, MAX_CLIENT_CONNECTIONS, "closing={}", !replace);
        let (handle, receiver) = connection_handle();
        spawn_worker(
            connections.clone(),
            "after-drain".into(),
            handle,
            move || drop(receiver),
        )
        .await
        .unwrap();
    }
}

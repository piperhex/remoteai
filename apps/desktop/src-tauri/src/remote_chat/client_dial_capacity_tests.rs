use super::*;
use crate::remote_chat::client_runtime;

async fn accept_pending(listener: &TcpListener) -> std::net::TcpStream {
    tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            match listener.accept() {
                Ok((socket, _)) => return socket,
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    tokio::time::sleep(Duration::from_millis(5)).await;
                }
                Err(error) => panic!("fixture accept failed: {error}"),
            }
        }
    })
    .await
    .unwrap()
}

async fn start_dial(
    connections: Arc<Mutex<ClientConnections>>,
    address: SocketAddr,
    file: bool,
) -> Result<String, String> {
    let mut request = request();
    request.identity.base_url = format!("http://{address}");
    let client_id = request.client_id.clone();
    let config = Config {
        websocket_url: format!("ws://{address}/device-chat"),
        access_token: "fixture".into(),
        device_id: "this-pc".into(),
        owner: "\"owner\"".into(),
    };
    let (configs, receiver) = watch::channel(Some(config));
    let (handle, commands) = connection_handle();
    let life = client_runtime::Lifecycle {
        configs: receiver,
        cancelled: handle.cancelled.clone(),
        traversal_authority: Arc::default(),
        bulk_events: None,
        port_streams: Arc::default(),
    };
    spawn_worker(connections, client_id.clone(), handle, move || {
        let _config_owner = configs;
        let events = Channel::new(|_| Ok(()));
        if file {
            client_runtime::run_file(
                FileOpenRequest {
                    client_id: request.client_id,
                    session_id: uuid::Uuid::new_v4().to_string(),
                    ticket: uuid::Uuid::new_v4().to_string(),
                    bulk_events: None,
                },
                events,
                commands,
                life,
            );
        } else {
            client_runtime::run(request, events, commands, life);
        }
    })
    .await?;
    Ok(client_id)
}

#[tokio::test]
async fn cancelled_chat_and_file_dials_keep_their_slots_until_real_sockets_exit() {
    let connections = Arc::new(Mutex::new(ClientConnections::default()));
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let address = listener.local_addr().unwrap();
    let mut sockets = Vec::new();
    let mut rejected = 0;
    for attempt in 0..MAX_CLIENT_CONNECTIONS * 2 {
        match start_dial(connections.clone(), address, attempt % 2 == 0).await {
            Ok(id) => {
                // Hold the WebSocket upgrade response: cancellation arrives during a real dial.
                sockets.push(accept_pending(&listener).await);
                connections.lock().await.close(&id);
            }
            Err(_) => rejected += 1,
        }
    }
    let opened = sockets.len();
    assert!(connections.lock().await.handles.is_empty());
    // Drop accepted sockets even if an assertion below exposes an admission regression.
    drop(sockets);
    tokio::time::timeout(Duration::from_secs(5), async {
        while connections.lock().await.workers.available_permits() != MAX_CLIENT_CONNECTIONS {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(opened, MAX_CLIENT_CONNECTIONS);
    assert_eq!(rejected, MAX_CLIENT_CONNECTIONS);
    eprintln!("dial audit: opened={opened}, rejected={rejected}, active_after_drain=0");
}

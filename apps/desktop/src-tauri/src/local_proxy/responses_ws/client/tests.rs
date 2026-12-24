use super::*;
use tungstenite::WebSocket;

fn wait_until(ready: impl Fn() -> bool) {
    let start = Instant::now();
    while !ready() {
        assert!(start.elapsed() < Duration::from_secs(2));
        thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn missing_pong_releases_the_reader_and_all_queued_frame_permits() {
    let server = Server::http("127.0.0.1:0").unwrap();
    let mut tcp = TcpStream::connect(server.server_addr().to_ip().unwrap()).unwrap();
    tcp.write_all(
        b"GET / HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n",
    )
    .unwrap();
    let upgrade = server
        .recv_timeout(Duration::from_secs(2))
        .unwrap()
        .unwrap();
    let header = Header::from_bytes("Sec-WebSocket-Accept", "fixture").unwrap();
    let mut client = Client::new(upgrade, header).unwrap();
    // Keep this peer alive and write-only for the entire test. No pong or TCP
    // shutdown can wake the reader on behalf of the timeout.
    let mut peer = WebSocket::from_raw_socket(tcp, Role::Client, None);
    let frame = Message::Text(
        json!({"type":"response.create","input":"queued"})
            .to_string()
            .into(),
    );
    for _ in 0..4 {
        peer.send(frame.clone()).unwrap();
    }
    wait_until(|| client.peer.frames.borrow().as_ref().unwrap().len() == 4);
    let first = client.read().unwrap();
    // The reader and every queued frame hold the same semaphore. Its last
    // strong reference disappears only when both resources have been freed.
    let budget = Arc::downgrade(first._permit.semaphore());
    drop(first);
    assert_eq!(client.peer.frames.borrow().as_ref().unwrap().len(), 3);
    assert!(client.confirm().is_err());
    assert!(client.control.closed.is_cancelled());
    assert!(client.signals().unwrap().probe.is_none());
    assert!(client.peer.frames.borrow().is_none());
    assert!(client.read().is_err());
    wait_until(|| budget.upgrade().is_none());
    drop(client);
    drop(peer);
}

use super::*;

#[test]
fn retire_at_the_reuse_limit_or_as_soon_as_the_worker_stops() {
    let (requests, incoming) = mpsc::channel(1);
    let opened = Instant::now();
    let socket = Socket { requests, opened };
    let boundary = opened + Duration::from_secs(59 * 60);
    assert!(!socket.needs_reconnect(boundary - Duration::from_millis(1)));
    assert!(socket.needs_reconnect(boundary));
    assert!(socket.needs_reconnect(opened + Duration::from_secs(60 * 60)));
    drop(incoming);
    assert!(socket.needs_reconnect(opened));
}

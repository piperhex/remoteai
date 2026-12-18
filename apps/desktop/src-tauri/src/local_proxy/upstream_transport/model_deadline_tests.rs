use super::*;
use crate::local_proxy::model_catalog_deadline;

#[test]
fn discovery_requests_keep_the_deadline_and_do_not_retry_transport_timeouts() {
    let deadline = Instant::now() + Duration::from_secs(1);
    let request = {
        let _scope = model_catalog_deadline::Scope::until(deadline);
        Request::prepare(reqwest::blocking::Client::new().get("http://127.0.0.1/models")).unwrap()
    };
    assert_eq!(request.deadline, Some(deadline));
    let error = Error::Timeout {
        phase: Phase::ResponseHeaders,
        sent_bytes: 0,
    };
    assert!(!request.can_retry(&error));
    let chat =
        Request::prepare(reqwest::blocking::Client::new().post("http://127.0.0.1/responses"))
            .unwrap();
    assert!(chat.deadline.is_none());
    assert!(chat.can_retry(&error));
}

#[test]
fn an_expired_catalog_budget_never_starts_another_connection() {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let _scope = model_catalog_deadline::Scope::until(Instant::now());
    let request = Request::prepare(
        reqwest::blocking::Client::new()
            .get(format!("http://{}/models", listener.local_addr().unwrap())),
    )
    .unwrap();
    assert!(matches!(request.send(), Err(Error::Timeout { .. })));
    assert_eq!(
        listener.accept().unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock
    );
}

#[test]
fn gui_catalog_scopes_share_the_original_140_second_deadline() {
    let started = Instant::now() - Duration::from_secs(30);
    let (_cancel, receiver) = watch::channel(());
    let request = {
        let _scope = model_catalog_deadline::Scope::gui(receiver, started);
        Request::prepare(reqwest::blocking::Client::new().get("http://127.0.0.1/models")).unwrap()
    };
    assert_eq!(request.deadline, Some(started + Duration::from_secs(140)));
    assert!(request.cancellation.is_some());
    assert!(model_catalog_deadline::cancellation().is_none());
    assert!(model_catalog_deadline::current().is_none());
    assert!(!request.can_retry(&Error::CatalogCancelled));
}

fn check_cancelled_socket(stall_body: bool) {
    use std::{
        io::{Read, Write},
        net::TcpListener,
        sync::mpsc,
        thread,
    };
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/models", listener.local_addr().unwrap());
    let (cancel, receiver) = watch::channel(());
    let (headers, ready) = mpsc::channel();
    let (done, result) = mpsc::channel();
    let task = thread::spawn(move || {
        let _scope = model_catalog_deadline::Scope::gui(receiver, Instant::now());
        let request = Request::prepare(reqwest::blocking::Client::new().get(url)).unwrap();
        let cancelled = match request.send() {
            Err(Error::CatalogCancelled) => !stall_body,
            Ok(response) => {
                headers.send(()).unwrap();
                response
                    .bytes()
                    .unwrap_err()
                    .to_string()
                    .contains("cancelled")
            }
            Err(error) => panic!("unexpected transport failure: {error}"),
        };
        done.send(cancelled).unwrap();
    });
    let (mut socket, _) = listener.accept().unwrap();
    let limit = Duration::from_secs(5);
    socket.set_read_timeout(Some(limit)).unwrap();
    let mut request = Vec::new();
    while !request.ends_with(b"\r\n\r\n") {
        let mut byte = [0];
        socket.read_exact(&mut byte).unwrap();
        request.extend(byte);
    }
    if stall_body {
        socket
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2000\r\n\r\n{")
            .unwrap();
        ready.recv_timeout(limit).unwrap();
    }
    drop(cancel);
    assert!(result.recv_timeout(limit).unwrap());
    task.join().unwrap();
}

#[test]
fn cancelling_a_gui_catalog_interrupts_the_header_wait() {
    check_cancelled_socket(false);
}

#[test]
fn cancelling_a_gui_catalog_interrupts_a_partial_body() {
    check_cancelled_socket(true);
}

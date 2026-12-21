use super::*;
use sha2::{Digest, Sha256};
use std::{
    cell::RefCell,
    io::Write,
    net::TcpListener,
    thread,
    time::{Duration, Instant},
};

const FIRST: &str = "HTTP/1.1 200 OK\r\nContent-Length: 10\r\nConnection: close\r\n\r\n0123";

fn partial(start: usize, bytes: &str) -> String {
    format!(
        "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {start}-9/10\r\n\
         Content-Length: {}\r\nConnection: close\r\n\r\n{bytes}",
        10 - start
    )
}

fn serve(listener: TcpListener, responses: Vec<String>) {
    listener.set_nonblocking(true).unwrap();
    let mut offset = 0;
    for response in responses {
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut stream = loop {
            match listener.accept() {
                Ok((stream, _)) => break stream,
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    assert!(Instant::now() < deadline, "missing request at {offset}");
                    thread::sleep(Duration::from_millis(5));
                }
                Err(error) => panic!("{error}"),
            }
        };
        stream.set_nonblocking(false).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        let mut request = Vec::new();
        while !request.ends_with(b"\r\n\r\n") {
            assert!(request.len() < 4096);
            let mut byte = [0];
            stream.read_exact(&mut byte).unwrap();
            request.push(byte[0]);
        }
        let request = String::from_utf8(request).unwrap().to_lowercase();
        if offset == 0 {
            assert!(!request.contains("\r\nrange:"));
        } else {
            assert!(request.contains(&format!("\r\nrange: bytes={offset}-\r\n")));
        }
        stream.write_all(response.as_bytes()).unwrap();
        offset += response.split_once("\r\n\r\n").unwrap().1.len();
    }
}

fn transfer(responses: Vec<String>) -> Result<Vec<u64>> {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let asset = Asset {
        name: "test".into(),
        browser_download_url: format!("http://{}/package", listener.local_addr().unwrap()),
        digest: Some(format!("sha256:{:x}", Sha256::digest(b"0123456789"))),
        size: 10,
    };
    let server = thread::spawn(move || serve(listener, responses));
    let client = Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(3))
        .build()
        .unwrap();
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("package");
    let progress = RefCell::new(Vec::new());
    let outcome = download(
        |value| progress.borrow_mut().push(value.downloaded),
        &client,
        &asset,
        &path,
    );
    server.join().unwrap();
    outcome?;
    assert_eq!(std::fs::read(path).unwrap(), b"0123456789");
    Ok(progress.into_inner())
}

#[test]
fn resumes_at_the_written_offset_and_verifies_the_combined_bytes() {
    let progress = transfer(vec![FIRST.into(), partial(4, "456"), partial(7, "789")]).unwrap();
    assert!(progress.windows(2).all(|pair| pair[0] < pair[1]));
    assert_eq!(progress.last(), Some(&10));
    let wrong_bytes = transfer(vec![FIRST.into(), partial(4, "xxxxxx")]);
    assert!(matches!(wrong_bytes, Err(GuiError::Integrity)));
}

#[test]
fn a_full_response_or_an_incorrect_range_cannot_be_appended() {
    for reply in [
        "HTTP/1.1 200 OK\r\nContent-Length: 6\r\nConnection: close\r\n\r\n456789".to_owned(),
        partial(3, "3456789"),
        partial(4, "456789").replace("/10", "/11"),
    ] {
        assert!(matches!(
            transfer(vec![FIRST.into(), reply]),
            Err(GuiError::Integrity)
        ));
    }
}

#[test]
fn a_repeatedly_interrupted_download_has_a_retry_limit() {
    let mut responses = vec![FIRST.into()];
    for offset in 4..4 + usize::from(MAX_RESUMES) {
        responses.push(partial(offset, "x"));
    }
    assert!(matches!(transfer(responses), Err(GuiError::Release)));
}

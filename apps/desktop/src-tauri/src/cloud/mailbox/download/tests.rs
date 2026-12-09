use super::*;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::oneshot,
};

async fn accept(listener: TcpListener) -> TcpStream {
    let (mut stream, _) = listener.accept().await.unwrap();
    let mut bytes = [0; 1024];
    assert!(stream.read(&mut bytes).await.unwrap() > 0);
    stream
}

async fn fixture(status: &str, mime: &str, length: u64, body: &[u8]) -> reqwest::Response {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/", listener.local_addr().unwrap());
    let mut wire =
        format!("HTTP/1.1 {status}\r\nContent-Type: {mime}\r\nContent-Length: {length}\r\n\r\n")
            .into_bytes();
    wire.extend(body);
    tokio::spawn(async move {
        accept(listener).await.write_all(&wire).await.unwrap();
    });
    reqwest::Client::builder()
        .no_proxy()
        .build()
        .unwrap()
        .get(url)
        .send()
        .await
        .unwrap()
}

#[tokio::test]
async fn enforces_binary_status_type_and_size_before_returning_bytes() {
    let bytes: &[u8] = &[0, 255, 254, 128, 127, 13, 10];
    assert_eq!(
        read(fixture("200 OK", MIME, 7, bytes).await).await.unwrap(),
        bytes
    );
    for (status, mime, length, expected) in [
        ("200 OK", "text/html", 7, UNAVAILABLE),
        (
            "200 OK",
            "application/octet-stream\r\nContent-Range: bytes 0-6/10",
            7,
            UNAVAILABLE,
        ),
        ("200 OK", "application/json", 7, UNAVAILABLE),
        ("206 Partial Content", MIME, 7, UNAVAILABLE),
        ("413 Too Large", "application/json", 7, TOO_LARGE),
        ("200 OK", MIME, MAX_ATTACHMENT_BYTES as u64 + 1, TOO_LARGE),
        ("200 OK", MIME, 9, UNAVAILABLE),
    ] {
        assert_eq!(
            read(fixture(status, mime, length, bytes).await)
                .await
                .unwrap_err(),
            expected
        );
    }
}

fn identity(id: &str) -> GuiCloudIdentity {
    GuiCloudIdentity {
        base_url: "https://test.invalid".into(),
        user_id: id.into(),
    }
}

#[tokio::test]
async fn cancel_closes_socket_while_waiting_for_headers_or_body() {
    for headers in [false, true] {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/", listener.local_addr().unwrap());
        let (started, waiting) = oneshot::channel();
        let server = tokio::spawn(async move {
            let mut stream = accept(listener).await;
            if headers {
                stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 100\r\nContent-Type: application/octet-stream\r\n\r\nA").await.unwrap();
            }
            started.send(()).unwrap();
            stream.read(&mut [0]).await
        });
        let id = Uuid::new_v4();
        let download = tokio::spawn(async move {
            download_operations::run(&identity("owner"), Some(id), async move {
                let client = reqwest::Client::builder().no_proxy().build().unwrap();
                read(client.get(url).send().await.unwrap()).await
            })
            .await
        });
        waiting.await.unwrap();
        download_operations::cancel(&identity("other"), id)
            .await
            .unwrap();
        assert!(!download.is_finished());
        download_operations::cancel(&identity("owner"), id)
            .await
            .unwrap();
        assert!(download.await.unwrap().is_err());
        let closure = tokio::time::timeout(Duration::from_secs(3), server)
            .await
            .unwrap()
            .unwrap();
        assert!(matches!(closure, Ok(0) | Err(_)));
    }
}

#[tokio::test]
async fn cancel_before_get_does_not_start_transfer() {
    let who = identity("before");
    let id = Uuid::new_v4();
    download_operations::cancel(&who, id).await.unwrap();
    let result: Result<(), String> = download_operations::run(&who, Some(id), async {
        panic!("cancelled future was polled");
    })
    .await;
    assert!(result.is_err());
}

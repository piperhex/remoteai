use super::*;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::oneshot,
    time::timeout,
};

async fn request(stream: &mut TcpStream) -> String {
    let mut bytes = Vec::new();
    while !bytes.ends_with(b"\r\n\r\n") && bytes.len() < 8192 {
        bytes.push(stream.read_u8().await.unwrap());
    }
    String::from_utf8(bytes).unwrap().to_ascii_lowercase()
}

fn login(token: &str) -> CloudCredentials {
    CloudCredentials {
        access_token: Some(token.into()),
        device_id: Some("test-device".into()),
        ..Default::default()
    }
}

#[tokio::test]
async fn shares_connections_but_replaces_credential_headers_and_rechecks_proxy() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = Url::parse(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
    let server = tokio::spawn(async move {
        for requests in [2, 1, 1] {
            let (mut stream, _) = listener.accept().await.unwrap();
            for token in ["first", "second"].iter().take(requests) {
                let headers = request(&mut stream).await;
                assert!(headers.contains(&format!("authorization: bearer {token}\r\n")));
                assert!(headers.contains("x-device-id: test-device\r\n"));
                assert!(headers.contains("accept: application/json\r\n"));
                stream
                    .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}")
                    .await
                    .unwrap();
            }
            // Keep the socket open. A new proxy or login must force a new connection.
            tokio::spawn(async move {
                let _ = stream.read_u8().await;
            });
        }
    });
    timeout(Duration::from_secs(5), async {
        let cache = MailHttp::default();
        for token in ["first", "second", "first"] {
            let response = fetch(&cache.client(None).unwrap(), &url, &login(token), false)
                .await
                .unwrap();
            assert_eq!(read_json(response).await.unwrap(), b"{}");
            if token == "second" {
                cache
                    .client(Some(
                        Url::parse("http://user:secret@localhost:1234").unwrap(),
                    ))
                    .unwrap();
                assert!(!format!("{cache:?}").contains("secret"));
            }
        }
        let new_login = MailHttp::default().client(None).unwrap();
        let response = fetch(&new_login, &url, &login("first"), false)
            .await
            .unwrap();
        assert_eq!(read_json(response).await.unwrap(), b"{}");
        server.await.unwrap();
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn aborts_pending_preview_even_when_http_client_is_retained() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = Url::parse(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
    let (started, waiting) = oneshot::channel();
    let server = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        request(&mut stream).await;
        stream
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\n{")
            .await
            .unwrap();
        started.send(()).unwrap();
        stream.read(&mut [0]).await
    });
    let owner = GuiCloudIdentity {
        base_url: url.to_string(),
        user_id: "test-user".into(),
    };
    let id = Uuid::new_v4();
    let cache = MailHttp::default();
    let client = cache.client(None).unwrap();
    let who = owner.clone();
    let preview = tokio::spawn(async move {
        download_operations::run(&who, Some(id), async move {
            read_json(fetch(&client, &url, &login("test"), false).await?).await
        })
        .await
    });
    timeout(Duration::from_secs(5), waiting)
        .await
        .unwrap()
        .unwrap();
    download_operations::cancel(&owner, id).await.unwrap();
    assert!(preview.await.unwrap().is_err());
    let closure = timeout(Duration::from_secs(5), server)
        .await
        .unwrap()
        .unwrap();
    assert!(matches!(closure, Ok(0) | Err(_)));
}

#[test]
fn validates_json_limits_and_only_returns_mail_errors() {
    assert_eq!(
        decode_json(StatusCode::NO_CONTENT, b"").unwrap(),
        Value::Null
    );
    assert_eq!(
        decode_json(
            StatusCode::NOT_FOUND,
            br#"{"message":"client.mail.invalid"}"#
        )
        .unwrap_err(),
        INVALID
    );
    assert_eq!(
        decode_json(StatusCode::FORBIDDEN, br#"{"message":"private data"}"#).unwrap_err(),
        UNAVAILABLE
    );
    assert!(decode_json(StatusCode::OK, &vec![b' '; MAX_MESSAGE_JSON + 1]).is_err());
}

use super::*;
use http::Metadata;
use std::{cell::Cell, fs, path::Path};
use tokio::{io::AsyncReadExt, net::TcpListener, time::timeout};

const ORIGIN: &str = "https://downloads.example.test";
const TAG: &str = "\"v1\"";
const TIMEOUT: Duration = Duration::from_secs(15);

fn metadata(tag: &str) -> Metadata {
    Metadata {
        etag: tag.to_owned(),
        mime: "text/plain; charset=UTF-8".into(),
        disposition: "attachment; filename=report.txt".into(),
        ..Metadata::default()
    }
}

fn reply(status: &str, headers: &str, body: &str) -> String {
    format!(
        "HTTP/1.1 {status}\r\nConnection: close\r\nContent-Type: text/plain\r\n\
         Content-Disposition: attachment; filename=report.txt\r\n{headers}\r\n{body}"
    )
}

fn full(body: &str) -> String {
    reply("200 OK", "ETag: \"v1\"\r\nContent-Length: 6\r\n", body)
}

fn partial(range: &str, body: &str) -> String {
    let headers = format!(
        "ETag: \"v1\"\r\nContent-Range: bytes {range}\r\nContent-Length: {}\r\n",
        body.len()
    );
    reply("206 Partial Content", &headers, body)
}

/// Raw HTTP lets the fixture cut a body short without a server framework fixing its length.
async fn serve(replies: Vec<String>) -> (String, tokio::task::JoinHandle<Vec<String>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!(
        "http://{}/file?part=a%2Bb&part=2",
        listener.local_addr().unwrap()
    );
    let task = tokio::spawn(async move {
        let mut requests = Vec::new();
        for reply in replies {
            let (mut socket, _) = timeout(TIMEOUT, listener.accept()).await.unwrap().unwrap();
            let mut data = Vec::new();
            while !data.ends_with(b"\r\n\r\n") {
                data.push(socket.read_u8().await.unwrap());
                assert!(data.len() < 8192);
            }
            requests.push(String::from_utf8(data).unwrap());
            socket.write_all(reply.as_bytes()).await.unwrap();
            socket.shutdown().await.unwrap();
        }
        requests
    });
    (url, task)
}

fn destination(root: &Path) -> PathBuf {
    root.join(uuid::Uuid::new_v4().to_string())
        .join("report.txt")
}

#[test]
fn refuses_credentials_and_non_http_urls() {
    for value in [
        "file:///x",
        "blob:https://example.org/id",
        "https://user:token@example.org/path",
    ] {
        assert!(Source::new(value, 42, Metadata::default()).is_none());
    }
    let too_large = crate::download_files::MAX_FILE_BYTES as i64 + 1;
    assert!(Source::new(ORIGIN, too_large, Metadata::default()).is_none());
    assert!(!Source::new(ORIGIN, 0, metadata("")).unwrap().accepts(1));
}

#[tokio::test]
async fn rejects_redirects_login_pages_and_changed_representations_before_handoff() {
    let replies = vec![
        reply("302 Found", "Location: /login\r\n", ""),
        full("login!").replace("text/plain", "text/html"),
        full("abcdef").replace("report.txt", "other.txt"),
        full("abcdef").replace("v1", "v2"),
        full("abcdef").replace("Length: 6", "Length: 7"),
        full("abcdef").replace("ETag:", "Content-Encoding: gzip\r\nETag:"),
        partial("0-5/6", "abcdef"),
    ];
    let count = replies.len();
    let (url, server) = serve(replies).await;
    let source = Source::new(&url, 6, metadata(TAG)).unwrap();
    for _ in 0..count {
        assert!(matches!(source.open(0).await, Err(Failure::Mismatch)));
    }
    for request in server.await.unwrap() {
        assert!(request.starts_with("GET /file?part=a%2Bb&part=2 HTTP/1.1"));
        let request = request.to_lowercase();
        assert!(!request.contains("cookie:"));
        assert!(!request.contains("authorization:"));
        assert!(!request.contains("referer:"));
        assert!(request.contains("accept-encoding: identity"));
    }
}

#[tokio::test]
async fn never_appends_an_unverified_range() {
    let replies = vec![
        partial("1-5/6", "bcdef"),
        partial("3-5/7", "def"),
        partial("3-5/6", "de"),
        partial("3-5/6", "def").replace("v1", "v2"),
        reply("416 Range Not Satisfiable", "", ""),
    ];
    let count = replies.len();
    let (url, server) = serve(replies).await;
    let source = Source::new(&url, 6, metadata(TAG)).unwrap();
    for _ in 0..count {
        assert!(matches!(source.open(3).await, Err(Failure::Mismatch)));
    }
    assert_eq!(server.await.unwrap().len(), count);
}

#[tokio::test]
async fn retries_a_truncated_body_without_exposing_the_partial_file() {
    let temp = tempfile::tempdir().unwrap();
    let path = destination(temp.path());
    let tail = partial("3-5/6", "def")
        .replace("Content-Type: text/plain\r\n", "")
        .replace(
            "Content-Disposition: attachment; filename=report.txt\r\n",
            "",
        );
    let (url, server) = serve(vec![full("abc"), tail]).await;
    let stream = Source::new(&url, 6, metadata(TAG))
        .unwrap()
        .open(0)
        .await
        .unwrap();
    let (send, receive) = mpsc::channel(4);
    let mut download = Download::new(stream, receive);
    let retried = Cell::new(false);
    let run = download.run(path.clone(), ORIGIN.into(), |progress| {
        assert!(!path.exists());
        if progress.status == Status::Failed {
            assert!(!retried.replace(true));
            assert_eq!(progress.received, 3);
            assert!(progress.can_resume);
            send.try_send(Action::AutoRetry).unwrap();
        }
    });
    assert!(timeout(TIMEOUT, run).await.unwrap().unwrap());
    let requests = server.await.unwrap();
    assert!(retried.get());
    let resume = requests[1].to_lowercase();
    assert!(resume.contains("range: bytes=3-\r\n"));
    assert!(resume.contains("if-range: \"v1\"\r\n"));
    assert_eq!(fs::read(path).unwrap(), b"abcdef");
    assert_eq!(fs::read_dir(temp.path()).unwrap().count(), 1);
}

#[tokio::test]
async fn resume_restarts_if_the_server_ignores_range_or_the_etag_is_weak() {
    for tag in [TAG, "W/\"v1\"", ""] {
        let temp = tempfile::tempdir().unwrap();
        let path = destination(temp.path());
        let reply = |body| full(body).replace(TAG, tag);
        let (url, server) = serve(vec![reply("bad"), reply("abcdef")]).await;
        let stream = Source::new(&url, 6, metadata(tag))
            .unwrap()
            .open(0)
            .await
            .unwrap();
        let (send, receive) = mpsc::channel(4);
        let mut download = Download::new(stream, receive);
        let run = download.run(path.clone(), ORIGIN.into(), |progress| {
            if progress.status == Status::Failed {
                send.try_send(Action::Retry).unwrap();
            }
        });
        assert!(timeout(TIMEOUT, run).await.unwrap().unwrap());
        let requests = server.await.unwrap();
        assert_eq!(requests[1].contains("range: bytes="), tag == TAG);
        assert_eq!(fs::read(path).unwrap(), b"abcdef");
    }
}

#[tokio::test]
async fn cancelled_paused_worker_drops_its_staging_directory() {
    let temp = tempfile::tempdir().unwrap();
    let path = destination(temp.path());
    let (url, server) = serve(vec![full("abcdef")]).await;
    let stream = Source::new(&url, 6, metadata(TAG))
        .unwrap()
        .open(0)
        .await
        .unwrap();
    let (send, receive) = mpsc::channel(4);
    send.try_send(Action::Pause).unwrap();
    let mut download = Download::new(stream, receive);
    let control = Cell::new(Some(send));
    let run = download.run(path, ORIGIN.into(), |progress| {
        if progress.status == Status::Paused {
            assert!(progress.can_resume);
            drop(control.take());
        }
    });
    assert!(!timeout(TIMEOUT, run).await.unwrap().unwrap());
    assert_eq!(server.await.unwrap().len(), 1);
    assert_eq!(fs::read_dir(temp.path()).unwrap().count(), 0);
}

#[tokio::test]
async fn unknown_length_or_empty_downloads_use_the_actual_received_length() {
    for body in ["abcdef", ""] {
        let temp = tempfile::tempdir().unwrap();
        let path = destination(temp.path());
        let (url, server) = serve(vec![reply("200 OK", "", body)]).await;
        let stream = Source::new(&url, -1, metadata(""))
            .unwrap()
            .open(0)
            .await
            .unwrap();
        let (_send, receive) = mpsc::channel(4);
        let mut download = Download::new(stream, receive);
        let run = download.run(path.clone(), ORIGIN.into(), |_| {});
        assert!(timeout(TIMEOUT, run).await.unwrap().unwrap());
        assert_eq!(server.await.unwrap().len(), 1);
        let completed = download.progress(Status::Completed);
        assert_eq!(completed.size, body.len() as u64);
        assert!(!completed.can_resume);
        assert_eq!(fs::read(path).unwrap(), body.as_bytes());
    }
}

#[tokio::test]
async fn publication_never_overwrites_an_existing_destination() {
    let temp = tempfile::tempdir().unwrap();
    let path = destination(temp.path());
    let mut staged = Destination::create(path.clone()).await.unwrap();
    staged.file.write_all(b"new").await.unwrap();
    fs::create_dir(path.parent().unwrap()).unwrap();
    fs::write(&path, b"existing").unwrap();
    let (_send, receiver) = mpsc::channel(1);
    assert!(staged.commit(ORIGIN.into(), 3, &receiver).await.is_err());
    assert!(Destination::create(path.clone()).await.is_err());
    assert_eq!(fs::read(path).unwrap(), b"existing");
    assert_eq!(fs::read_dir(temp.path()).unwrap().count(), 1);
}

#[tokio::test]
async fn cancelled_or_incomplete_staging_cannot_be_published() {
    let temp = tempfile::tempdir().unwrap();
    for cancelled in [false, true] {
        let path = destination(temp.path());
        let mut staged = Destination::create(path.clone()).await.unwrap();
        staged.file.write_all(b"abc").await.unwrap();
        let (send, receiver) = mpsc::channel(1);
        if cancelled {
            drop(send);
            assert!(!staged.commit(ORIGIN.into(), 3, &receiver).await.unwrap());
        } else {
            assert!(matches!(
                staged.commit(ORIGIN.into(), 6, &receiver).await,
                Err(Failure::Mismatch)
            ));
        }
        assert!(!path.exists());
        assert_eq!(fs::read_dir(temp.path()).unwrap().count(), 0);
    }
}

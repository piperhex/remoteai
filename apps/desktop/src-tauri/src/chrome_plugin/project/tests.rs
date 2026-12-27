use super::*;
use crate::chrome_plugin::{protocol::BrowserReply, transport};
use serde_json::json;
use std::{fs, io, net::TcpListener, thread};

#[test]
fn chrome_preserves_session_and_permission_decisions_across_project_calls() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path();
    let mut record = config::ClientRecord {
        home: root.join("home"),
        token: config::new_token(),
        enabled: true,
    };
    let key = (config::client_id(&record.home), Uuid::new_v4());
    config::save(root, &key.0, &record).unwrap();
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    listener.set_nonblocking(true).unwrap();
    let id = Uuid::new_v4();
    fs::create_dir(root.join("endpoints")).unwrap();
    fs::write(
        root.join(format!("endpoints/{id}.json")),
        json!({"name":"test","id":id,"port":listener.local_addr().unwrap().port()}).to_string(),
    )
    .unwrap();
    let params = |name: &str| json!({"name":name, "arguments":{"browserId":id,"tabId":45}});
    let peer = thread::spawn(move || {
        let started = Instant::now();
        let mut session = None;
        let mut lease = None;
        for step in ["session", "snapshot", "click", "screenshot", "finish"] {
            let mut stream = loop {
                match listener.accept() {
                    Ok((stream, _)) => break stream,
                    Err(err)
                        if err.kind() == io::ErrorKind::WouldBlock
                            && started.elapsed() < Duration::from_secs(8) =>
                    {
                        thread::sleep(Duration::from_millis(2))
                    }
                    Err(err) => panic!("{err}"),
                }
            };
            stream.set_nonblocking(false).unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            let req: Value = transport::read_frame(&mut stream, transport::MAX_REQUEST_BYTES)
                .unwrap()
                .unwrap();
            if step == "session" {
                assert_eq!(req["type"], "session");
                assert!(req["sessionId"].is_string());
                session = Some(req["sessionId"].clone());
            } else {
                assert_eq!(req["request"]["operation"], step);
                assert_eq!(req.get("sessionId"), session.as_ref());
            }
            let reply = match step {
                "snapshot" => BrowserReply::error("paused"),
                "click" => BrowserReply::error("site permission denied"),
                "screenshot" => BrowserReply {
                    error: None,
                    result: Some(json!({"image":{"mimeType":"image/png","data":"test-frame"}})),
                },
                "finish" => {
                    assert_eq!(req["request"]["args"], json!({"tabIds":[45]}));
                    BrowserReply {
                        error: None,
                        result: Some(json!({"failedTabIds":[]})),
                    }
                }
                _ => BrowserReply {
                    error: None,
                    result: Some(json!({})),
                },
            };
            transport::write_frame(&mut stream, &reply, transport::MAX_RESPONSE_BYTES).unwrap();
            if step == "session" {
                lease = Some(stream);
            }
        }
        drop(lease);
    });
    for (name, message) in [
        ("browser_snapshot", "paused"),
        ("browser_click", "site permission denied"),
    ] {
        let reply = call(root, &key, params(name)).unwrap();
        assert_eq!(reply["isError"], true);
        assert_eq!(reply["content"][0]["text"], message);
    }
    let screenshot = call(root, &key, params("browser_screenshot")).unwrap();
    assert_eq!(screenshot["content"][1]["data"], "test-frame");
    let finish = json!({"name":"browser_finish","arguments":{"browserId":id,"tabIds":[45]}});
    assert_eq!(call(root, &key, finish).unwrap()["isError"], false);
    peer.join().unwrap();
    let other = (key.0.clone(), Uuid::new_v4());
    assert!(!Arc::ptr_eq(
        &acquire(&key).unwrap(),
        &acquire(&other).unwrap()
    ));
    record.enabled = false;
    config::save(root, &key.0, &record).unwrap();
    assert!(matches!(
        call(root, &key, params("browser_snapshot")),
        Err(BrowserError::Disabled)
    ));
    let mut registry = sessions().lock().unwrap();
    registry.remove(&key);
    registry.remove(&other);
}

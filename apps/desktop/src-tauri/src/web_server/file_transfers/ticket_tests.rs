use super::*;
use tiny_http::TestRequest;

fn security() -> WebRequestSecurity {
    WebRequestSecurity {
        lan_api_key: Some(Arc::from("test-key")),
        public_origin: None,
    }
}

fn request() -> TestRequest {
    TestRequest::new()
        .with_remote_addr("192.168.1.10:20000".parse().unwrap())
        .with_header(header("Host", "192.168.1.20:18080"))
}

fn make_ticket() -> (PreparedTicket, std::path::PathBuf) {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("test.cs");
    std::fs::write(&path, b"download body").unwrap();
    let file = ExportFile {
        directory,
        path: path.clone(),
        filename: "test.cs".into(),
    };
    let ticket = prepare(file, &request().into(), &security()).unwrap();
    (ticket, path)
}

fn download_request(ticket: &PreparedTicket) -> TestRequest {
    request()
        .with_method(Method::Get)
        .with_path(&format!("{PATH_PREFIX}download/{}/file", ticket.token))
        .with_header(header(
            "Cookie",
            &format!("rai_dl_{}={}", ticket.token, ticket.cookie),
        ))
}

#[test]
fn download_tickets_are_private_bound_expiring_and_single_use() {
    let (ticket, path) = make_ticket();
    let url = format!("{PATH_PREFIX}download/{}/file", ticket.token);
    let no_cookie: Request = request().with_path(&url).with_method(Method::Get).into();
    assert_eq!(claim(&no_cookie, &security()).err(), Some(StatusCode(403)));
    let wrong_cookie = request()
        .with_path(&url)
        .with_method(Method::Get)
        .with_header(header("Cookie", &format!("rai_dl_{}=wrong", ticket.token)))
        .into();
    assert_eq!(
        claim(&wrong_cookie, &security()).err(),
        Some(StatusCode(403))
    );
    let foreign = download_request(&ticket)
        .with_header(header("Origin", "http://attacker.test"))
        .into();
    assert_eq!(claim(&foreign, &security()).err(), Some(StatusCode(403)));
    let cross_site = download_request(&ticket)
        .with_header(header("Sec-Fetch-Site", "cross-site"))
        .into();
    assert_eq!(claim(&cross_site, &security()).err(), Some(StatusCode(403)));
    let wrong_peer = download_request(&ticket)
        .with_remote_addr("192.168.1.11:20000".parse().unwrap())
        .into();
    assert_eq!(claim(&wrong_peer, &security()).err(), Some(StatusCode(403)));
    let rotated = WebRequestSecurity {
        lan_api_key: Some(Arc::from("rotated-key")),
        public_origin: None,
    };
    assert_eq!(
        claim(&download_request(&ticket).into(), &rotated).err(),
        Some(StatusCode(403))
    );
    let (_, consumed) = claim(&download_request(&ticket).into(), &security()).unwrap();
    assert!(path.exists());
    assert_eq!(
        claim(&download_request(&ticket).into(), &security()).err(),
        Some(StatusCode(404))
    );
    drop(consumed);
    assert!(!path.exists());

    let (expired, expired_path) = make_ticket();
    registry()
        .lock()
        .unwrap()
        .get_mut(&expired.token)
        .unwrap()
        .expires = Instant::now();
    assert_eq!(
        claim(&download_request(&expired).into(), &security()).err(),
        Some(StatusCode(404))
    );
    assert!(!expired_path.exists());
    let (reaped, reaped_path) = make_ticket();
    remove(&reaped.token);
    assert!(!reaped_path.exists());
}

#[test]
fn export_authorization_requires_the_management_key_and_same_origin() {
    let export = || {
        request()
            .with_method(Method::Post)
            .with_path(&format!("{PATH_PREFIX}export/diagnostics"))
    };
    assert_eq!(security().authorize(&export().into()), Err(StatusCode(401)));
    assert_eq!(
        security().authorize(&export().with_header(header("X-API-Key", "wrong")).into()),
        Err(StatusCode(401))
    );
    let authorized = export()
        .with_header(header("X-API-Key", "test-key"))
        .with_header(header("Origin", "http://192.168.1.20:18080"))
        .into();
    assert_eq!(security().authorize(&authorized), Ok(()));
    let foreign = export()
        .with_header(header("X-API-Key", "test-key"))
        .with_header(header("Origin", "http://attacker.test"))
        .into();
    assert_eq!(security().authorize(&foreign), Err(StatusCode(403)));
}

#[test]
fn cookie_is_private_strict_and_never_uses_forwarding_headers() {
    let ticket = PreparedTicket {
        token: "a".repeat(64),
        cookie: "b".repeat(64),
        filename: "test.cs".into(),
        secure: false,
        result: None,
    };
    let cookie = cookie_header(&ticket, 120);
    assert!(cookie.contains("HttpOnly; SameSite=Strict"));
    assert!(!cookie.contains("Secure"));
    assert!(cookie.contains("Max-Age=120"));
    assert!(cookie_header(
        &PreparedTicket {
            secure: true,
            ..ticket
        },
        0
    )
    .ends_with("; Secure"));
}

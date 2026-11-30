use super::*;

fn proxy_security() -> WebRequestSecurity {
    WebRequestSecurity {
        lan_api_key: Some(Arc::from("proxy-key")),
        public_origin: Some(Arc::from("https://remoteai.example.test")),
    }
}

fn proxy_request() -> tiny_http::TestRequest {
    tiny_http::TestRequest::new()
        .with_remote_addr("127.0.0.1:54321".parse().unwrap())
        .with_header(header("Host", "remoteai.example.test"))
        .with_header(header("Origin", "https://remoteai.example.test"))
}

#[test]
fn configured_https_proxy_requires_key_even_on_loopback() {
    let security = proxy_security();
    assert_eq!(
        security.authorize(&proxy_request().into()),
        Err(StatusCode(401))
    );
    let authenticated = proxy_request()
        .with_header(header("X-API-Key", "proxy-key"))
        .into();
    assert_eq!(security.authorize(&authenticated), Ok(()));
    // A public-origin deployment cannot inherit the local convenience bypass when headers are absent.
    assert_eq!(
        security.authorize(&tiny_http::TestRequest::new().into()),
        Err(StatusCode(401))
    );
}

#[test]
fn proxy_configuration_does_not_trust_foreign_origins_or_forwarded_headers() {
    let security = proxy_security();
    for (origin, host) in [
        ("https://attacker.invalid", "remoteai.example.test"),
        ("https://remoteai.example.test", "attacker.invalid"),
        ("null", "remoteai.example.test"),
    ] {
        let request = tiny_http::TestRequest::new()
            .with_header(header("Origin", origin))
            .with_header(header("Host", host))
            .with_header(header("X-API-Key", "proxy-key"))
            .with_header(header("X-Forwarded-Host", "remoteai.example.test"))
            .into();
        assert_eq!(security.authorize(&request), Err(StatusCode(403)));
    }
    let local = WebRequestSecurity {
        public_origin: None,
        ..security
    };
    let request = tiny_http::TestRequest::new()
        .with_header(header("Host", "127.0.0.1:9999"))
        .with_header(header("X-Forwarded-For", "192.168.1.9"))
        .into();
    assert_eq!(local.authorize(&request), Err(StatusCode(401)));
}

#[test]
fn public_origin_configuration_is_an_exact_https_origin() {
    assert_eq!(
        configured_public_origin(Some("https://host.test:8443/".into())).unwrap(),
        Some("https://host.test:8443".into())
    );
    for value in [
        "http://host.test",
        "https://host.test/path",
        "https://user@host.test",
        "https://host.test?query",
        "https://host.test#fragment",
    ] {
        assert!(
            configured_public_origin(Some(value.into())).is_err(),
            "{value}"
        );
    }
}

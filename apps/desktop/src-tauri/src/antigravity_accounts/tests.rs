use super::*;
use serde_json::json;

// Only set by the isolated loopback proxy test process.
pub(crate) static TEST_ENDPOINT: std::sync::OnceLock<String> = std::sync::OnceLock::new();

pub(crate) fn save_test_login(root: &std::path::Path, subject: &str) -> String {
    store::save_login(
        root,
        store::Login {
            subject: subject.into(),
            email: format!("{subject}@example.test"),
            credentials: credentials(),
            catalog: quota::catalog(&json!({"models":{
                "gemini-test":{}, "claude-test":{}, "gemini-3.1-flash-image":{}, "gemini-nano-banana-3":{},
                "gemini-3.6-flash-medium":{}, "gemini-3.6-flash-high":{},
                "gemini-helium-high":{}, "gemini-helium-low":{}, "gemini-helium-xhigh":{},
                "claude-opus-5-5-medium":{}, "claude-opus-5-5-max":{}
            }}))
            .unwrap(),
            expected: None,
        },
    )
    .unwrap()
}

pub(super) fn oauth() -> std::sync::Arc<oauth_settings::OAuthClient> {
    std::sync::Arc::new(oauth_settings::OAuthClient {
        client_id: "test-desktop".into(),
        client_secret: "test-value".into(),
    })
}

fn credentials() -> Credentials {
    Credentials {
        access_token: "private-access".into(),
        refresh_token: "private-refresh".into(),
        expires_at: i64::MAX,
        project: "project".into(),
        tier: "g1-pro-tier".into(),
    }
}

#[test]
fn pkce_matches_rfc7636_and_requests_offline_authorization() {
    let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    let url = url::Url::parse(
        &login::authorization("state", verifier, &oauth().client_id, client::REDIRECT).unwrap(),
    )
    .unwrap();
    let fields = url
        .query_pairs()
        .collect::<std::collections::HashMap<_, _>>();
    assert_eq!(
        fields["code_challenge"],
        "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
    );
    assert_eq!(fields["access_type"], "offline");
    assert_eq!(fields["client_id"], "test-desktop");
    assert_eq!(fields["redirect_uri"], client::REDIRECT);
    assert!(!url.as_str().contains(verifier));
}

#[test]
fn callback_requires_exact_origin_path_unique_state_and_code() {
    assert_eq!(
        login::callback(
            "http://localhost:8085/callback?state=ok&code=a%2Bb",
            "ok",
            client::REDIRECT
        )
        .unwrap(),
        "a+b"
    );
    for input in [
        "code",
        "http://evil.test/callback?state=ok&code=x",
        "http://localhost:8085/other?state=ok&code=x",
        "http://localhost:8085/callback?code=x",
        "http://localhost:8085/callback?state=bad&code=x",
        "http://localhost:8085/callback?state=ok&state=ok&code=x",
        "http://localhost:8085/callback?state=ok&code=x&code=y",
        "http://localhost:8085/callback?state=ok&error=denied",
        "http://user@localhost:8085/callback?state=ok&code=x",
    ] {
        assert!(
            login::callback(input, "ok", client::REDIRECT).is_err(),
            "{input}"
        );
    }
}

#[test]
fn vault_binds_ciphertext_to_account_and_metadata_excludes_credentials() {
    let root = tempfile::tempdir().unwrap();
    let id = store::save_login(
        root.path(),
        store::Login {
            subject: "user".into(),
            email: "user@example.test".into(),
            credentials: credentials(),
            catalog: quota::catalog(&json!({"models":{"gemini-test":{}}})).unwrap(),
            expected: None,
        },
    )
    .unwrap();
    let metadata = store::list(root.path(), None, None).unwrap();
    assert!(metadata[0].get("proxyRunning").is_none());
    assert!(!metadata.to_string().contains("private-"));
    let path = root
        .path()
        .join("accounts")
        .join(&id)
        .join("antigravity.json");
    let saved = std::fs::read_to_string(&path).unwrap();
    assert!(!saved.contains("private-"));
    // Profiles created before quota discovery remain usable until their first refresh.
    let mut legacy: serde_json::Value = serde_json::from_str(&saved).unwrap();
    legacy.as_object_mut().unwrap().remove("usage");
    std::fs::write(&path, serde_json::to_vec(&legacy).unwrap()).unwrap();
    assert_eq!(
        store::list(root.path(), None, Some(false)).unwrap()[0]["usage"]["windows"],
        json!([])
    );
    let sealed = vault::seal(&id, &credentials()).unwrap();
    assert!(vault::open("another-account", &sealed).is_err());
    assert_eq!(
        store::credentials(root.path(), &id, None, || Ok(oauth()))
            .unwrap()
            .access_token,
        "private-access"
    );
    store::delete(root.path(), &id).unwrap();
    assert!(store::credentials(root.path(), &id, None, || Ok(oauth())).is_err());
}

#[test]
fn reauthorization_cannot_replace_another_identity() {
    let root = tempfile::tempdir().unwrap();
    assert!(store::save_login(
        root.path(),
        store::Login {
            subject: "other".into(),
            email: "other@example.test".into(),
            credentials: credentials(),
            catalog: quota::catalog(&json!({"models":{"gemini-test":{}}})).unwrap(),
            expected: Some("antigravity_00000000000000000000000000000000".into())
        }
    )
    .is_err());
    assert_eq!(
        store::list(root.path(), None, Some(false)).unwrap(),
        json!([])
    );
}

#[test]
fn pending_authorization_is_scoped_and_cancellation_invalidates_it() {
    let root = tempfile::tempdir().unwrap();
    let other = tempfile::tempdir().unwrap();
    let status = login::start(root.path(), None, oauth()).unwrap();
    let id = status["loginId"].as_str().unwrap();
    assert!(login::cancel(other.path(), id).is_err());
    login::cancel(root.path(), id).unwrap();
    assert!(matches!(
        login::submit(root.path(), id, "ignored"),
        Err(Error::Expired)
    ));
}

#[test]
fn project_forms_and_paid_tiers_are_preserved() {
    assert_eq!(client::project_id(&json!("project")), Some("project"));
    assert_eq!(
        client::project_id(&json!({"id":"project"})),
        Some("project")
    );
    assert_eq!(credentials().endpoint(), client::DAILY_URL);
    assert!(!store::is_id("antigravity_../../secrets"));
}

#[test]
fn startup_and_each_login_fetch_anonymous_oauth_settings() {
    use std::{thread, time::Duration};
    use tiny_http::{Response, Server};

    let server = Server::http("127.0.0.1:0").unwrap();
    let mut context = tauri::test::mock_context(tauri::test::noop_assets());
    context.config_mut().identifier = format!("test.remoteai.antigravity.{}", uuid::Uuid::new_v4());
    let app = tauri::test::mock_builder().build(context).unwrap();
    let settings = crate::models::AppSettings {
        cloud_base_url: Some(format!("http://{}/prefix", server.server_addr())),
        ..Default::default()
    };
    crate::storage::write_app_settings(app.handle(), &settings).unwrap();
    let worker = thread::spawn(move || {
        for (status, id) in [(200, "startup"), (200, "first"), (200, "second"), (503, "")] {
            let request = server
                .recv_timeout(Duration::from_secs(10))
                .unwrap()
                .unwrap();
            assert_eq!(request.url(), "/prefix/antigravity/oauth-client");
            assert!(!request
                .headers()
                .iter()
                .any(|h| h.field.equiv("Authorization") || h.field.equiv("Cookie")));
            let body = json!({"clientId":id,"clientSecret":"fixture-secret"}).to_string();
            request
                .respond(Response::from_string(body).with_status_code(status))
                .unwrap();
        }
    });
    setup(app.handle());
    assert_eq!(
        oauth_settings::current(app.handle()).unwrap().client_id,
        "startup"
    );
    for id in ["first", "second"] {
        let result = execute(app.handle(), Request::Start { account_id: None }).unwrap();
        let url = url::Url::parse(result["authorizationUrl"].as_str().unwrap()).unwrap();
        assert!(url
            .query_pairs()
            .any(|(key, value)| key == "client_id" && value == id));
        assert!(!result.to_string().contains("fixture-secret"));
        execute(
            app.handle(),
            Request::Cancel {
                login_id: result["loginId"].as_str().unwrap().into(),
            },
        )
        .unwrap();
        assert_eq!(oauth_settings::current(app.handle()).unwrap().client_id, id);
    }
    assert!(matches!(
        execute(app.handle(), Request::Start { account_id: None }),
        Err(Error::Network)
    ));
    assert!(matches!(
        oauth_settings::current(app.handle()),
        Err(Error::Network)
    ));
    worker.join().unwrap();
    std::fs::remove_dir_all(app.path().app_data_dir().unwrap()).unwrap();
}

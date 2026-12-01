use super::*;
use serde_json::json;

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
    let url = url::Url::parse(&login::authorization("state", verifier).unwrap()).unwrap();
    let fields = url
        .query_pairs()
        .collect::<std::collections::HashMap<_, _>>();
    assert_eq!(
        fields["code_challenge"],
        "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
    );
    assert_eq!(fields["access_type"], "offline");
    assert_eq!(fields["redirect_uri"], client::REDIRECT);
    assert!(!url.as_str().contains(verifier));
}

#[test]
fn callback_requires_exact_origin_path_unique_state_and_code() {
    assert_eq!(
        login::callback("http://localhost:8085/callback?state=ok&code=a%2Bb", "ok").unwrap(),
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
        assert!(login::callback(input, "ok").is_err(), "{input}");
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
            models: vec!["gemini-test".into()],
            expected: None,
        },
    )
    .unwrap();
    let metadata = store::list(root.path()).unwrap().to_string();
    assert!(!metadata.contains("private-"));
    let path = root
        .path()
        .join("accounts")
        .join(&id)
        .join("antigravity.json");
    let saved = std::fs::read_to_string(path).unwrap();
    assert!(!saved.contains("private-"));
    let sealed = vault::seal(&id, &credentials()).unwrap();
    assert!(vault::open("another-account", &sealed).is_err());
    assert_eq!(
        store::credentials(root.path(), &id, None)
            .unwrap()
            .access_token,
        "private-access"
    );
    store::delete(root.path(), &id).unwrap();
    assert!(store::credentials(root.path(), &id, None).is_err());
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
            models: vec!["gemini-test".into()],
            expected: Some("antigravity_00000000000000000000000000000000".into())
        }
    )
    .is_err());
    assert_eq!(store::list(root.path()).unwrap(), json!([]));
}

#[test]
fn pending_authorization_is_scoped_and_cancellation_invalidates_it() {
    let root = tempfile::tempdir().unwrap();
    let other = tempfile::tempdir().unwrap();
    let status = login::start(root.path(), None).unwrap();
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

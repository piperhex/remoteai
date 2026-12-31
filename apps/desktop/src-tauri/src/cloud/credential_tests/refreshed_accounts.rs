use super::*;
use crate::cloud::account_auth_sync::{schedule, Signal};
use crate::storage::{managed_auth_path, read_state, write_managed_auth_if_changed};

const PROBE: &str = "CSW_REFRESHED_ACCOUNT_SYNC_PROBE";

#[test]
fn refreshed_credentials_upload_and_download_without_blocking_polling_or_switching_accounts() {
    let directory = tempfile::tempdir().unwrap();
    let result = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "cloud::credential_tests::refreshed_accounts::isolated_refreshed_account_probe",
            "--nocapture",
        ])
        .env(PROBE, "1")
        .env("CODEX_HOME", directory.path())
        .env("NO_PROXY", "127.0.0.1,localhost")
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}\n{}",
        String::from_utf8_lossy(&result.stdout),
        String::from_utf8_lossy(&result.stderr)
    );
}

fn install_account(fixture: &Fixture, name: &str) -> String {
    let payload = json!({"sub": name, "email": format!("{name}@example.test"),
        "https://api.openai.com/auth": {"chatgpt_account_id": format!("{name}-workspace")}});
    let token = format!("e30.{}.sig", URL_SAFE_NO_PAD.encode(payload.to_string()));
    let mut auth = json!({"tokens": {"access_token": token, "id_token": token,
        "refresh_token": "rotated-rt"}, "last_refresh": Utc::now().to_rfc3339()});
    canonicalize_chatgpt_auth(&mut auth).unwrap();
    let (_, _, _, id) = account_fields(&auth).unwrap();
    write_managed_auth_if_changed(&resolve_paths(fixture.app.handle()).unwrap(), &id, &auth)
        .unwrap();
    id
}

fn upload_committed_credentials(fixture: &Fixture, id: &str) {
    let upload = refreshed_account_uploader(fixture.app.handle(), id).unwrap();
    upload();
    let mut pending = fixture.recv(&format!("/sync/accounts/{id}"));
    let mut body = String::new();
    pending.as_reader().read_to_string(&mut body).unwrap();
    let payload: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(pending.method(), &tiny_http::Method::Put);
    assert_eq!(payload["auth"]["tokens"]["refresh_token"], "rotated-rt");
    assert!(payload["fieldModifiedAt"]["auth"].as_str().is_some());
    fixture.assert_directory_available();
    respond(pending, 200, json!({"id": id}));
}

fn newer_remote_account(fixture: &Fixture, id: &str) -> CloudAccountPayload {
    let mut remote = collect_local_account(fixture.app.handle(), id).unwrap();
    remote.auth["tokens"]["refresh_token"] = "newer-remote-rt".into();
    let modified = (Utc::now() + chrono::Duration::minutes(1)).to_rfc3339();
    remote.auth["last_refresh"] = modified.clone().into();
    remote.field_modified_at.auth = modified.clone();
    remote.last_modified_at = modified;
    remote.active = true;
    remote
}

async fn download_notification(fixture: &Fixture, id: &str) {
    let app = fixture.app.handle();
    let second = install_account(fixture, "second-rotation");
    let unrelated = install_account(fixture, "unchanged");
    let ids = vec![id.to_owned(), second.clone(), "missing".into()];
    let accounts =
        [id, second.as_str(), unrelated.as_str()].map(|key| newer_remote_account(fixture, key));
    let session = HookSession::capture(&fixture.credentials()).unwrap();
    let pull = schedule(app, &session, Signal::Rotated(ids)).unwrap();
    let pending = fixture.recv("/sync/accounts");
    fixture.assert_directory_available();
    respond(
        pending,
        200,
        json!({"accounts": accounts, "deletedAccountIds": []}),
    );
    pull.await.unwrap();
    let paths = resolve_paths(fixture.app.handle()).unwrap();
    let saved = |key| read_json(&managed_auth_path(&paths, key)).unwrap();
    assert_eq!(saved(id)["tokens"]["refresh_token"], "newer-remote-rt");
    assert_eq!(saved(&second)["tokens"]["refresh_token"], "newer-remote-rt");
    assert_eq!(saved(&unrelated)["tokens"]["refresh_token"], "rotated-rt");
    assert!(read_state(&paths).active_account_id.is_none());
}

async fn discard_download_after_cloud_account_switch(fixture: &Fixture, id: &str) {
    let app = fixture.app.handle().clone();
    let id = id.to_owned();
    let mut remote = newer_remote_account(fixture, &id);
    remote.auth["tokens"]["refresh_token"] = "previous-cloud-user-rt".into();
    let session = HookSession::capture(&fixture.credentials()).unwrap();
    let pull = tauri::async_runtime::spawn_blocking(move || {
        super::super::refreshed_accounts::pull_refreshed_accounts(
            &app,
            &session,
            &HashSet::from([id]),
        )
    });
    let pending = fixture.recv("/sync/accounts");
    fixture.login("second");
    respond(
        pending,
        200,
        json!({"accounts": [remote], "deletedAccountIds": []}),
    );
    assert!(pull.await.unwrap().is_err());
    let paths = resolve_paths(fixture.app.handle()).unwrap();
    assert_eq!(
        read_json(&managed_auth_path(&paths, &remote.id)).unwrap()["tokens"]["refresh_token"],
        "newer-remote-rt"
    );
}

async fn recover_after_one_legacy_notification(fixture: &Fixture) {
    let app = fixture.app.handle();
    let active = install_account(fixture, "active");
    let announced = install_account(fixture, "announced");
    let paths = resolve_paths(app).unwrap();
    let mut state = read_state(&paths);
    state.active_account_id = Some(active.clone());
    write_state(&paths, &state).unwrap();
    let accounts = [&active, &announced].map(|id| newer_remote_account(fixture, id));
    let session = HookSession::capture(&fixture.credentials()).unwrap();
    let first = schedule(app, &session, Signal::Rotated(vec![announced.clone()])).unwrap();
    let request = fixture.recv("/sync/accounts");
    assert_eq!(request.method(), &tiny_http::Method::Get);
    respond(request, 503, json!({}));
    first.await.unwrap();
    assert!(fixture.server.try_recv().unwrap().is_none());

    // Refresh the login token before reauthenticating the socket. No second notification.
    let other = fixture.request("/protected");
    respond(fixture.recv("/protected"), 401, json!({}));
    respond(fixture.recv("/auth/refresh"), 200, rotated_tokens());
    respond(fixture.recv("/protected"), 200, json!({}));
    other.join().unwrap().unwrap();
    let current = HookSession::capture(&fixture.credentials()).unwrap();
    let retry = schedule(app, &current, Signal::Authenticated).unwrap();
    let request = fixture.recv("/sync/accounts");
    assert!(request.headers().iter().any(|header| {
        header.field.equiv("Authorization") && header.value.as_str() == "Bearer access-rotated"
    }));
    fixture.assert_directory_available();
    respond(
        request,
        200,
        json!({"accounts": accounts, "deletedAccountIds": []}),
    );
    retry.await.unwrap();
    assert!(schedule(app, &current, Signal::Authenticated).is_none());
    assert_eq!(read_state(&paths).active_account_id.as_ref(), Some(&active));
    let saved = |id| read_json(&managed_auth_path(&paths, id)).unwrap();
    assert_eq!(saved(&active)["tokens"]["refresh_token"], "rotated-rt");
    assert_eq!(
        saved(&announced)["tokens"]["refresh_token"],
        "newer-remote-rt"
    );
}

#[tokio::test(flavor = "current_thread")]
async fn isolated_refreshed_account_probe() {
    if std::env::var(PROBE).as_deref() != Ok("1") {
        return;
    }
    let fixture = Fixture::new();
    let id = install_account(&fixture, "refreshed-user");
    upload_committed_credentials(&fixture, &id);
    download_notification(&fixture, &id).await;
    recover_after_one_legacy_notification(&fixture).await;
    discard_download_after_cloud_account_switch(&fixture, &id).await;
}

//! Publish committed credentials even when the following usage request fails or has no UI caller.
use super::*;

const UPLOAD_ATTEMPTS: u64 = 3;

/// Called on the compatibility reader's blocking worker, never on the socket or UI thread.
/// A skipped read must not acknowledge notifications newer than an incoming snapshot.
pub(super) fn pull_refreshed_accounts<R: Runtime>(
    app: &tauri::AppHandle<R>,
    login: &HookSession,
    ids: &HashSet<String>,
) -> Result<bool, String> {
    let (mut settings, mut credentials) = cloud_snapshot(app)?;
    // Same-login token refresh is fine. A replacement login must never inherit the request.
    if !login.current(app) || account_updates_active(app) {
        return Ok(false);
    }
    let remote = get_remote_accounts(app, &api_client()?, &mut settings, &mut credentials)?;
    if account_updates_active(app) {
        return Ok(false);
    }
    let mut changed = false;
    let mut failure = None;
    for account in remote
        .accounts
        .iter()
        .filter(|account| ids.contains(&account.id))
    {
        // A malformed record must not prevent the other announced rotations from landing.
        match with_cloud_session(app, &credentials, || {
            apply_remote_account_with_activation(app, account, false)
        }) {
            Ok(applied) => changed |= applied,
            Err(error) => failure = Some(error),
        }
    }
    if changed {
        app.emit("accounts-changed", ())
            .map_err(|error| error.to_string())?;
    }
    persist_cloud_sync(app, &settings, &credentials)?;
    failure.map_or(Ok(true), Err)
}

pub(crate) fn refreshed_account_uploader<R: Runtime>(
    app: &tauri::AppHandle<R>,
    id: &str,
) -> Result<impl Fn() + Send + 'static, String> {
    // Capture the login generation before requesting new Codex credentials. A later login must
    // never receive an upload from the previous cloud account, including delayed retries.
    let (settings, credentials) = cloud_snapshot(app)?;
    let app = app.clone();
    let id = id.to_owned();
    Ok(move || {
        if settings.cloud_user_id.is_none() || credentials.access_token.is_none() {
            return;
        }
        let app = app.clone();
        let id = id.clone();
        let mut settings = settings.clone();
        let mut credentials = credentials.clone();
        tauri::async_runtime::spawn_blocking(move || {
            for attempt in 1..=UPLOAD_ATTEMPTS {
                if ensure_cloud_session(&app, &credentials).is_err() {
                    return;
                }
                let result = api_client().and_then(|client| {
                    put_remote_account(&app, &client, &mut settings, &mut credentials, &id)?;
                    persist_cloud_sync(&app, &settings, &credentials)
                });
                match result {
                    Ok(()) => return,
                    Err(error) => {
                        eprintln!("Refreshed account upload attempt {attempt} failed: {error}")
                    }
                }
                if attempt < UPLOAD_ATTEMPTS {
                    std::thread::sleep(Duration::from_secs(attempt));
                }
            }
            // The saved Auth field timestamp remains dirty for a subsequent full sync.
        });
    })
}

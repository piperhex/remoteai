//! Google authorization and managed Antigravity accounts. All I/O runs on request workers.
mod client;
mod login;
mod oauth_settings;
mod quota;
mod store;
#[cfg(test)]
mod tests;
mod vault;

use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{Emitter, Manager, Runtime};

pub(crate) use client::{Credentials, USER_AGENT};
pub(crate) use oauth_settings::setup;
pub(crate) use store::{is_id, provider, providers};
type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, thiserror::Error)]
pub(crate) enum Error {
    #[error("client.officialAccounts.invalidRequest")]
    Invalid,
    #[error("client.officialAccounts.storageFailed")]
    Storage,
    #[error("client.officialAccounts.keychainFailed")]
    Keychain,
    #[error("client.officialAccounts.loginExpired")]
    Expired,
    #[error("client.officialAccounts.stateMismatch")]
    State,
    #[error("client.officialAccounts.signInRequired")]
    SignedOut,
    #[error("client.officialAccounts.busy")]
    Busy,
    #[error("client.antigravity.networkFailed")]
    Network,
    #[error("client.antigravity.projectUnavailable")]
    Project,
    #[error("client.antigravity.noModels")]
    Models,
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum Request {
    List,
    Start {
        account_id: Option<String>,
    },
    Submit {
        login_id: String,
        callback_url: String,
    },
    Cancel {
        login_id: String,
    },
    Refresh {
        id: String,
    },
    Delete {
        id: String,
    },
}

#[tauri::command]
pub(crate) async fn antigravity_account_request<R: Runtime>(
    app: tauri::AppHandle<R>,
    request: Request,
) -> std::result::Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || execute(&app, request))
        .await
        .map_err(|_| Error::Storage.to_string())?
        .map_err(|error| error.to_string())
}

fn execute<R: Runtime>(app: &tauri::AppHandle<R>, request: Request) -> Result<Value> {
    let root = app.path().app_data_dir().map_err(|_| Error::Storage)?;
    let value = match request {
        Request::List => return store::list(&root),
        Request::Start { account_id } => {
            return login::start(&root, account_id, oauth_settings::reload(app)?)
        }
        Request::Cancel { login_id } => {
            login::cancel(&root, &login_id)?;
            return Ok(Value::Null);
        }
        Request::Submit {
            login_id,
            callback_url,
        } => json!({
            "id": login::submit(&root, &login_id, &callback_url)?
        }),
        Request::Refresh { id } => {
            store::refresh(&root, &id, &*oauth_settings::current(app)?)?;
            Value::Null
        }
        Request::Delete { id } => {
            store::delete(&root, &id)?;
            Value::Null
        }
    };
    app.emit("providers-changed", ())
        .map_err(|_| Error::Storage)?;
    app.emit("accounts-changed", ())
        .map_err(|_| Error::Storage)?;
    crate::codex_gui::web::publish(
        app,
        "codex-gui-event",
        &json!({
            "method": "guiAccounts/changed", "params": {}
        }),
    );
    Ok(value)
}

pub(crate) fn credentials<R: Runtime>(
    app: &tauri::AppHandle<R>,
    id: &str,
    rejected_token: Option<&str>,
) -> Result<Credentials> {
    let root = app.path().app_data_dir().map_err(|_| Error::Storage)?;
    store::credentials(&root, id, rejected_token, || oauth_settings::current(app))
}

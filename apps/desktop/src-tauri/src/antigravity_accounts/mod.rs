//! Google authorization and managed Antigravity accounts. All I/O runs on request workers.
mod client;
mod external;
mod login;
pub(crate) mod models;
mod oauth_settings;
mod quota;
mod store;
#[cfg(test)]
pub(crate) mod tests;
mod vault;

use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{Emitter, Manager, Runtime};

pub(crate) use client::{Credentials, USER_AGENT};
pub(crate) use external::activate;
pub(crate) use oauth_settings::setup;
pub(crate) use store::{catalog_names, is_id, provider, providers};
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
    #[error("client.errorsCodexGui.turnOnProxyModeFirst")]
    ProxyRequired,
    #[error("client.errors.theSwitchDidNotCompletePleaseTryAgain")]
    Switch,
    #[error("client.officialAccounts.credentialsChanged")]
    Changed,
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
    Activate {
        id: String,
    },
    Deactivate {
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
        Request::List => return external::list(app, &root),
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
        Request::Activate { id } => {
            activate(app, &id)?;
            return Ok(Value::Null);
        }
        Request::Deactivate { id } => {
            external::deactivate(app, &id)?;
            return Ok(Value::Null);
        }
        Request::Delete { id } => {
            external::delete(app, &root, &id)?;
            Value::Null
        }
    };
    app.emit("providers-changed", ())
        .map_err(|_| Error::Storage)?;
    notify_accounts(app)?;
    Ok(value)
}

/// Invalidate local and connected account lists without changing the Agent Hub selection.
fn notify_accounts<R: Runtime>(app: &tauri::AppHandle<R>) -> Result<()> {
    app.emit("accounts-changed", ())
        .map_err(|_| Error::Storage)?;
    crate::codex_gui::web::publish(
        app,
        "codex-gui-event",
        &json!({
            "method": "guiAccounts/changed", "params": {}
        }),
    );
    Ok(())
}

pub(crate) fn credentials<R: Runtime>(
    app: &tauri::AppHandle<R>,
    id: &str,
    rejected_token: Option<&str>,
) -> Result<Credentials> {
    let root = app.path().app_data_dir().map_err(|_| Error::Storage)?;
    store::credentials(&root, id, rejected_token, || oauth_settings::current(app))
}

//! Local conversation controls for authenticated device calls. Never dispatch an arbitrary RPC or route to a peer.
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};
mod projects;

use super::{
    connected, operations,
    protocol::{identifier, Create, Mutation, Send},
    summaries, Error, GuiState, Result,
};
use crate::cloud::HookSession;
use crate::codex_gui::{
    connection::Connection,
    model_settings::{self, ModelSelection},
    protocol::{directory, GuiRequest},
    workspaces,
};

#[derive(Deserialize)]
#[serde(tag = "action", rename_all_fields = "camelCase", deny_unknown_fields)]
enum Call {
    #[serde(rename = "project.list")]
    Projects {
        search: Option<String>,
        cursor: Option<String>,
    },
    // Only the authenticated settings route can validate a folder before saving it.
    #[serde(rename = "project.check")]
    Check { cwd: String },
    #[serde(rename = "conversation.list")]
    List {
        search: Option<String>,
        cursor: Option<String>,
        cwd: Option<String>,
    },
    #[serde(rename = "conversation.read")]
    Read {
        thread_id: String,
        cwd: Option<String>,
    },
    #[serde(rename = "conversation.stop")]
    Stop {
        thread_id: String,
        turn_id: String,
        cwd: Option<String>,
    },
    #[serde(rename = "conversation.create")]
    Create {
        request_id: String,
        message: String,
        title: Option<String>,
        cwd: Option<String>,
    },
    #[serde(rename = "conversation.append")]
    Append {
        request_id: String,
        message: String,
        thread_id: String,
        cwd: Option<String>,
    },
}

/// Only machine-readable codes cross the webhook boundary. Do not return provider or filesystem errors.
pub(crate) async fn execute(app: AppHandle, session: HookSession, request: Value) -> Value {
    if !session.current(&app) {
        return json!({"error":"conversation_unavailable"});
    }
    let result = match serde_json::from_value(request) {
        Ok(Call::Projects { search, cursor }) => projects::list(&app, search, cursor).await,
        Ok(Call::Check { cwd }) => check_project(Some(cwd))
            .await
            .map(|_| json!({"valid":true})),
        Ok(call) => run(&app, &session, call).await,
        Err(_) => Err(Error::Invalid),
    };
    if !session.current(&app) {
        return json!({"error":"unknown_outcome"});
    }
    match result {
        Ok(reply) => reply,
        Err(Error::Invalid) => json!({"error":"invalid_request"}),
        Err(Error::ProjectMismatch) => json!({"error":"project_mismatch"}),
        Err(Error::RequestConflict) => json!({"error":"request_conflict"}),
        Err(Error::Changed) => json!({"error":"changed"}),
        Err(Error::Storage) => json!({"error":"unknown_outcome"}),
        Err(_) => json!({"error":"conversation_unavailable"}),
    }
}

async fn run(app: &AppHandle, session: &HookSession, call: Call) -> Result<Value> {
    let state = app.state::<GuiState>();
    super::super::connect(app.clone(), &state, true, false).await?;
    let client = connected(&state).await?;
    if !session.current(app) {
        return Err(Error::Unavailable);
    }
    let mutation = match call {
        Call::List {
            search,
            cursor,
            cwd,
        } => return list(&client, search, cursor, cwd).await,
        Call::Read { thread_id, cwd } => {
            let result = thread(&client, &thread_id, cwd.as_deref()).await?;
            return conversation(&thread_id, result);
        }
        Call::Stop {
            thread_id,
            turn_id,
            cwd,
        } => {
            let state = thread(&client, &thread_id, cwd.as_deref()).await?;
            if !session.current(app) {
                return Err(Error::Unavailable);
            }
            return stop(&client, &state, thread_id, turn_id).await;
        }
        write => prepare_mutation(write, default_model(app, &client)).await?,
    };
    mutation.validate()?;
    if !session.current(app) {
        return Err(Error::Unavailable);
    }
    let receipt =
        operations::execute(app, &client, &state.conversation_tools.journal, mutation).await?;
    Ok(public_receipt(receipt))
}

async fn prepare_mutation(
    call: Call,
    default_model: impl std::future::Future<Output = Result<ModelSelection>>,
) -> Result<Mutation> {
    match call {
        Call::Append {
            request_id,
            thread_id,
            message,
            cwd,
        } => {
            validate_project(cwd.as_deref())?;
            Ok(Mutation::Send(Send {
                request_id,
                thread_id,
                message,
                expected_cwd: cwd,
            }))
        }
        Call::Create {
            request_id,
            message,
            title,
            cwd,
        } => {
            let cwd = check_project(cwd).await?;
            Ok(Mutation::Create(Create {
                request_id,
                message,
                title,
                cwd,
                model: None,
                effort: None,
                caller: Some(default_model.await?),
                inherited_access: None,
            }))
        }
        _ => Err(Error::Invalid),
    }
}

fn validate_project(cwd: Option<&str>) -> Result<()> {
    let Some(cwd) = cwd else { return Ok(()) };
    // Do not trigger a Windows network logon by checking a UNC path from an external sender.
    if cwd.len() > 16_384
        || cwd.chars().any(char::is_control)
        || cwd.replace('\\', "/").starts_with("//")
        || !std::path::Path::new(cwd).is_absolute()
    {
        return Err(Error::Invalid);
    }
    Ok(())
}

// Check a user-edited folder before reserving the inbox request ID, so a typo can be corrected.
async fn check_project(cwd: Option<String>) -> Result<Option<String>> {
    validate_project(cwd.as_deref())?;
    let Some(path) = cwd else { return Ok(None) };
    tauri::async_runtime::spawn_blocking(move || {
        directory(&path).map_err(|_| Error::Invalid)?;
        Ok(Some(path))
    })
    .await
    .map_err(|_| Error::Unavailable)?
}

async fn default_model(app: &AppHandle, client: &Connection) -> Result<ModelSelection> {
    if let Some(choice) = model_settings::draft_selection(app.clone())
        .await
        .map_err(|_| Error::ModelContext)?
    {
        return Ok(choice);
    }
    let models = client.request("model/list", json!({"limit":100})).await?;
    catalog_default(&models)
}

fn catalog_default(models: &Value) -> Result<ModelSelection> {
    let items = models["data"].as_array().ok_or(Error::ModelContext)?;
    let model = items
        .iter()
        .find(|entry| entry["isDefault"] == true)
        .or_else(|| items.first())
        .ok_or(Error::ModelContext)?;
    serde_json::from_value(
        json!({"model":model["model"], "effort":model["defaultReasoningEffort"]}),
    )
    .map_err(|_| Error::ModelContext)
}

fn public_receipt(receipt: Value) -> Value {
    match receipt["status"].as_str() {
        Some("sent" | "steered") => json!({
            "threadId":receipt["threadId"],"turnId":receipt["turnId"],"status":receipt["status"]
        }),
        Some("failed") if receipt["error"] == "project_mismatch" => {
            json!({"error":"project_mismatch"})
        }
        Some("failed") => json!({"error":"invalid_request"}),
        _ => json!({"error":"unknown_outcome","threadId":receipt["threadId"]}),
    }
}

async fn list(
    client: &Connection,
    search: Option<String>,
    cursor: Option<String>,
    cwd: Option<String>,
) -> Result<Value> {
    let (method, params) = list_request(search, cursor, cwd.as_deref())?;
    let mut result = client.request(method, params).await?;
    workspaces::hide_project_paths(&mut result, &client.projectless_root);
    // Older CLI versions can ignore the optional server-side filter.
    if let Some(rows) = result["data"].as_array_mut() {
        rows.retain(|row| operations::require_project(row, cwd.as_deref()).is_ok());
    }
    listing(&result)
}

/// Filter on the server before it chooses the page so a quiet project can still be found.
pub(in crate::codex_gui) fn list_request(
    search: Option<String>,
    cursor: Option<String>,
    cwd: Option<&str>,
) -> Result<(&'static str, Value)> {
    validate_project(cwd)?;
    if search.as_ref().is_some_and(|s| s.len() > 512)
        || cursor.as_ref().is_some_and(|s| s.len() > 2048)
    {
        return Err(Error::Invalid);
    }
    let request = GuiRequest::List {
        limit: Some(30),
        cursor,
        archived: false,
        search,
    };
    let (method, mut params) = request.into_rpc()?;
    if let Some(path) = cwd {
        params["cwd"] = projects::filters(path);
    }
    Ok((method, params))
}

fn listing(result: &Value) -> Result<Value> {
    let data = result["data"].as_array().ok_or(Error::Changed)?;
    let rows: Vec<Value> = data
        .iter()
        .filter(|row| row["id"].is_string())
        .take(30)
        .map(|row| {
            let name: String = row["name"]
                .as_str()
                .filter(|s| !s.is_empty())
                .or_else(|| row["preview"].as_str())
                .unwrap_or_default()
                .chars()
                .take(160)
                .collect();
            json!({"threadId":row["id"], "name":name, "cwd":row["cwd"],
            "status":row["status"]["type"], "updatedAt":row["updatedAt"]})
        })
        .collect();
    Ok(json!({"conversations":rows, "nextCursor":result["nextCursor"]}))
}

async fn thread(client: &Connection, id: &str, cwd: Option<&str>) -> Result<Value> {
    identifier(id)?;
    validate_project(cwd)?;
    let mut result = client
        .request("thread/read", json!({"threadId":id,"includeTurns":true}))
        .await?;
    workspaces::hide_project_paths(&mut result, &client.projectless_root);
    operations::require_project(&result["thread"], cwd)?;
    Ok(result)
}

fn conversation(id: &str, result: Value) -> Result<Value> {
    let active = operations::active_turn(id, &result)
        .ok()
        .flatten()
        .map(str::to_owned);
    let summary = summaries::read(id, result)?;
    Ok(
        json!({"threadId":id, "name":summary["name"], "status":summary["status"]["type"],
        "cwd":summary["cwd"],"turnId":active, "messages":summary["messages"], "truncated":summary["truncated"]}),
    )
}

fn interrupt_request(id: &str, turn: &str, state: &Value) -> Result<GuiRequest> {
    identifier(turn)?;
    if operations::active_turn(id, state)? != Some(turn) {
        return Err(Error::Changed);
    }
    Ok(GuiRequest::Interrupt {
        thread_id: id.to_owned(),
        turn_id: turn.to_owned(),
    })
}

async fn stop(client: &Connection, state: &Value, id: String, turn: String) -> Result<Value> {
    let (method, params) = interrupt_request(&id, &turn, state)?.into_rpc()?;
    client.request(method, params).await?;
    Ok(json!({"status":"stopping","threadId":id,"turnId":turn}))
}

#[cfg(all(test, windows))]
mod host_access_tests;
#[cfg(test)]
mod tests;

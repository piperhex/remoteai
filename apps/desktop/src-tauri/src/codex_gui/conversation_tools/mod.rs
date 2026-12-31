//! Built-in, authenticated MCP transport for GUI conversation operations.
#[cfg(all(test, windows))]
pub(crate) mod browser_capture_smoke;
mod browser_tools;
mod destination_access;
mod http;
mod inheritance;
mod journal;
mod operations;
mod protocol;
mod remote;
mod remote_copy;
pub(crate) mod remote_host;
mod screenshot_artifact;
mod selection;
mod ssh_tools;
mod summaries;
#[cfg(test)]
mod tests;
mod titles;
pub(crate) mod webhook;

use serde_json::{json, Value};
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

use super::{connected, GuiState};

#[derive(Debug, thiserror::Error)]
pub(super) enum Error {
    #[error("project_mismatch")]
    ProjectMismatch,
    #[error("对话请求无效，请检查消息、项目目录和模型设置。")]
    Invalid,
    #[error("无法读取当前对话的模型设置，请指定模型和推理强度后重试。")]
    ModelContext,
    #[error("这个请求标识已用于其他内容，请为新消息使用新的请求标识。")]
    RequestConflict,
    #[error("暂时无法保存发送记录，请先检查对话，勿重复发送。")]
    Storage,
    #[error("暂时无法连接对话工具，请重新打开对话后重试。")]
    Unavailable,
    #[error("对话状态已变化，请重新查询后再发送。")]
    Changed,
    #[error(transparent)]
    Gui(#[from] super::GuiError),
    #[error(transparent)]
    Browser(#[from] crate::provider_browser::automation::Error),
    #[error(transparent)]
    Ssh(#[from] csw_ssh_client::Error),
}

impl From<serde_json::Error> for Error {
    fn from(_: serde_json::Error) -> Self {
        Self::Invalid
    }
}

type Result<T> = std::result::Result<T, Error>;

#[derive(Default)]
pub(super) struct Runtime {
    listener: Mutex<Option<http::Listener>>,
    journal: journal::Journal,
}

/// Pass private connection settings only to the GUI engine, never the user's other Codex homes.
pub(super) async fn configure(
    app: AppHandle,
    command: &mut tokio::process::Command,
) -> super::Result<()> {
    let config = tauri::async_runtime::spawn_blocking(move || http::start(&app))
        .await
        .map_err(|_| super::GuiError::Startup)?
        .map_err(|_| super::GuiError::Startup)?;
    for (key, value) in config {
        command.arg("-c").arg(format!(
            "mcp_servers.{}.{key}={value}",
            protocol::SERVER_NAME
        ));
    }
    Ok(())
}

pub(super) fn shutdown(app: &AppHandle) {
    crate::cloud::close_agent_ssh_terminals(app);
    match app.state::<GuiState>().conversation_tools.listener.lock() {
        Ok(mut listener) => {
            if let Some(listener) = listener.take() {
                listener.stop();
            }
        }
        Err(_) => eprintln!("Codex GUI conversation tools cleanup failed"),
    }
}

async fn execute(app: AppHandle, mut params: Value) -> Result<Value> {
    if matches!(
        params["name"].as_str(),
        Some("gui_lounge_read" | "gui_lounge_send")
    ) {
        return Ok(super::discovery::lounge::execute(app, params).await);
    }
    if params["name"] == "gui_discovery_document" {
        return Ok(super::discovery::execute(app, params).await);
    }
    if matches!(
        params["name"].as_str(),
        Some("gui_webhook_get_status" | "gui_webhook_set_status")
    ) {
        return Ok(super::discovery::webhooks::execute(app, params).await);
    }
    if params["name"] == "gui_list_computers" {
        return remote::list(app, &params).await;
    }
    if matches!(
        params["name"].as_str(),
        Some("gui_ssh_profiles" | "gui_ssh_execute" | "gui_ssh_terminal")
    ) {
        return ssh_tools::execute(app, params).await;
    }
    if matches!(
        params["name"].as_str(),
        Some(
            "gui_browser_open"
                | "gui_browser_use"
                | "gui_browser_finish"
                | "gui_browser_preferences"
        )
    ) {
        return browser_tools::execute(app, params).await;
    }
    let destination = protocol::route(&mut params)?;
    let mut tool = protocol::parse(&params)?;
    if let protocol::Tool::Mutate(protocol::Mutation::Create(args)) = &mut tool {
        let client = connected(&app.state::<GuiState>()).await?;
        args.inherited_access = inheritance::caller_access(&client, &params).await?;
    }
    if let Some(device_id) = destination {
        return remote::call(app, device_id, &params, &tool).await;
    }
    execute_local(app, tool).await
}

async fn execute_local(app: AppHandle, tool: protocol::Tool) -> Result<Value> {
    let state = app.state::<GuiState>();
    let client = connected(&state).await?;
    match tool {
        protocol::Tool::List(args) => Ok(client.running_conversations(args.cursor).await?),
        protocol::Tool::Read(args) => {
            let mut response = client
                .request(
                    "thread/read",
                    json!({"threadId": args.thread_id, "includeTurns": true}),
                )
                .await?;
            super::workspaces::hide_project_paths(&mut response, &client.projectless_root);
            summaries::read(&args.thread_id, response)
        }
        protocol::Tool::Mutate(mutation) => {
            operations::execute(&app, &client, &state.conversation_tools.journal, mutation).await
        }
    }
}

//! Centralize project isolation below ordinary, queued, forked, restored and retried requests.
use super::Client;
use crate::codex_gui::{
    agent_projects::{self, settings, Binding},
    error::{GuiError, Result},
};
use serde_json::{json, Value};

impl Client {
    pub(super) async fn project_request(&self, method: &str, mut params: Value) -> Result<Value> {
        let binding = match method {
            "thread/start" | "thread/resume" | "thread/fork" | "turn/start" => {
                agent_projects::lookup(&self.projectless_root, method, &params)?
            }
            _ => None,
        };
        let Some(mut binding) = binding else {
            let workspace = self.request_workspace(method, &params).await?;
            return self.exchange(method, params, workspace).await;
        };
        if method == "thread/fork" {
            let (app, root) = (self.app.clone(), self.projectless_root.clone());
            binding = tauri::async_runtime::spawn_blocking(move || {
                agent_projects::create(&app, &root, binding.key)
            })
            .await
            .map_err(|_| GuiError::ProjectComputer)??;
        }
        params["cwd"] = json!(binding.cwd(&self.projectless_root));
        let workspace = self.request_workspace(method, &params).await?;
        if method == "turn/start" {
            let writable = settings::isolate_turn(&mut params);
            if self.side_chats.contains(&params).await {
                // The attached thread has no project helper. Never activate its project grant.
                params["approvalPolicy"] = json!("never");
                return self.exchange(method, params, workspace).await;
            }
            let thread = params["threadId"]
                .as_str()
                .ok_or(GuiError::InvalidRequest)?
                .to_owned();
            agent_projects::begin(&self.notification_session, binding.grant, &thread, writable)?;
            let result = self.exchange(method, params, workspace).await;
            if result.is_err() {
                agent_projects::finish(&self.notification_session, &thread);
            }
            return result;
        }
        // A process-wide reload between reading the server list and registering the thread
        // could otherwise add a newly installed agent tool to the isolated conversation.
        let _registration = self.project_loads.read().await;
        self.configure_project(&binding, &mut params).await?;
        if method == "thread/start" {
            params["environments"] = json!([]);
        }
        let data = self.exchange(method, params, workspace).await?;
        if method != "thread/resume" {
            let thread = data
                .pointer("/thread/id")
                .and_then(Value::as_str)
                .ok_or(GuiError::ProjectComputer)?
                .to_owned();
            let root = self.projectless_root.clone();
            tauri::async_runtime::spawn_blocking(move || {
                agent_projects::remember(&root, &thread, &binding)
            })
            .await
            .map_err(|_| GuiError::ProjectComputer)??;
        }
        Ok(data)
    }

    async fn configure_project(&self, binding: &Binding, params: &mut Value) -> Result<()> {
        let (app, root, record) = (
            self.app.clone(),
            self.projectless_root.clone(),
            binding.clone(),
        );
        let helper = tauri::async_runtime::spawn_blocking(move || {
            record.check_directory(&root)?;
            crate::remote_command::project::codex_helper(&app, record.grant, &record.key)
                .map_err(|_| GuiError::ProjectComputer)
        })
        .await
        .map_err(|_| GuiError::ProjectComputer)??;
        let effective = self
            .exchange(
                "config/read",
                json!({"includeLayers":false,"cwd":params["cwd"]}),
                None,
            )
            .await?;
        // A side question uses the inherited text only. Do not attach the project helper
        // or replace the side-chat instructions with the ordinary project task instructions.
        if params["attachToSource"] == true || self.side_chats.contains(params).await {
            return crate::codex_gui::side_chat::disable_servers(params, &effective);
        }
        settings::configure(params, &effective, helper)
    }
}

//! Apply model defaults at conversation boundaries without interrupting active work.
use super::{context_capacity::ThreadConfig, Client};
use crate::codex_gui::{
    context_settings::{self, ContextSettings},
    error::{GuiError, Result},
    model_context,
};
use crate::local_proxy::{gui_images::ImageTool, gui_speed};
use serde_json::{json, Value};

fn selected_model(params: &Value) -> Option<&str> {
    params
        .pointer("/collaborationMode/settings/model")
        .and_then(Value::as_str)
        .or_else(|| params["model"].as_str())
}

impl Client {
    async fn websockets(&self) -> Result<bool> {
        use crate::local_proxy::websocket_settings::{proxy_websockets, Scope};
        proxy_websockets(self.app.clone(), Scope::AgentHub)
            .await
            .map_err(|_| GuiError::ContextSettings)
    }

    pub(super) async fn effective_context(
        &self,
        settings: &ContextSettings,
        params: &Value,
    ) -> Result<ContextSettings> {
        if settings.capacity.is_some() {
            return Ok(settings.clone());
        }
        let Some(model) = selected_model(params) else {
            return Ok(settings.clone());
        };
        let capacity = model_context::capacity(self.app.clone(), model.to_owned())
            .await
            .map_err(|_| GuiError::ContextSettings)?;
        Ok(ContextSettings { capacity })
    }

    pub(super) async fn thread_config(&self, id: &str, params: &Value) -> Result<ThreadConfig> {
        let (context, image_tool, websockets) = tokio::join!(
            context_settings::for_thread(self.app.clone(), id.to_owned()),
            ImageTool::for_thread(&self.app, Some(id)),
            self.websockets(),
        );
        let mut config = ThreadConfig {
            context: context.map_err(|_| GuiError::ContextSettings)?,
            image_tool,
            websockets: websockets?,
        };
        let model = if let Some(model) = selected_model(params) {
            json!({"model": model})
        } else {
            // This may be the first load from disk. Apply the restriction before any goal can run.
            let mut request = json!({"threadId": id, "excludeTurns": true});
            crate::codex_gui::home::scope_thread_request("thread/resume", &mut request);
            config.apply(&mut request);
            self.request_raw("thread/resume", request).await?
        };
        config.context = self.effective_context(&config.context, &model).await?;
        Ok(config)
    }

    pub(super) async fn start_with_context(
        &self,
        method: &str,
        mut params: Value,
    ) -> Result<Value> {
        let speed = gui_speed::initial(&self.app, params["threadId"].as_str()).await;
        // A fork gets its own account assignment rather than inheriting its parent's binding.
        let settings = ThreadConfig {
            context: self
                .effective_context(&ContextSettings::default(), &params)
                .await?,
            image_tool: ImageTool::for_thread(&self.app, None).await,
            websockets: self.websockets().await?,
        };
        settings.apply(&mut params);
        let result = self.request_raw(method, params).await?;
        if let Some(id) = result.pointer("/thread/id").and_then(Value::as_str) {
            gui_speed::created(&self.app, id, speed).await;
            *self.context_capacity.thread(id).await.applied.lock().await = settings;
        }
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn collaboration_model_takes_precedence_and_missing_models_are_not_guessed() {
        assert_eq!(
            selected_model(&json!({"model": "base",
            "collaborationMode": {"settings": {"model": "plan"}}})),
            Some("plan")
        );
        assert_eq!(selected_model(&json!({"model": "base"})), Some("base"));
        assert_eq!(selected_model(&json!({})), None);
    }
}

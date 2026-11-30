use super::Client;
use crate::codex_gui::{
    error::{GuiError, Result},
    protocol::GuiResponse,
};

impl Client {
    pub(in crate::codex_gui) async fn remote_computers(&self) -> Result<GuiResponse> {
        let computers = crate::remote_command::catalog::list(self.app.clone(), self.home.clone())
            .await
            .map_err(GuiError::RemoteComputer)?;
        Ok(GuiResponse {
            data: serde_json::json!(computers),
        })
    }
}

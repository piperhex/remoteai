//! The receiving computer only executes the four conversation controls against its own GUI.
use serde::Deserialize;
use serde_json::Value;
use tauri::{AppHandle, Manager, Webview};

use super::{protocol, Error, GuiState};

#[derive(Deserialize)]
#[serde(try_from = "Value")]
pub(crate) struct HostConversationTool(protocol::Tool);

impl TryFrom<Value> for HostConversationTool {
    type Error = String;

    fn try_from(params: Value) -> Result<Self, String> {
        if !matches!(
            params["name"].as_str(),
            Some(
                "gui_create_conversation"
                    | "gui_send_message"
                    | "gui_read_conversation"
                    | "gui_list_running_conversations"
            )
        ) || params["arguments"].get("deviceId").is_some()
        {
            return Err(Error::Invalid.to_string());
        }
        protocol::parse(&params)
            .map(Self)
            .map_err(|error| error.to_string())
    }
}

#[tauri::command]
pub(crate) async fn codex_gui_conversation_tool(
    app: AppHandle,
    window: Webview,
    params: HostConversationTool,
) -> Result<Value, String> {
    if window.label() != "main" {
        return Err(Error::Unavailable.to_string());
    }
    // Remote access may be the first use of the engine after launching the desktop app.
    super::super::connect(app.clone(), &app.state::<GuiState>(), true, false)
        .await
        .map_err(|error| error.to_string())?;
    super::execute_local(app, params.0)
        .await
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_accepts_valid_conversation_calls_for_this_computer() {
        for (name, arguments) in [
            (
                "gui_create_conversation",
                json!({"requestId":"r","message":"hello"}),
            ),
            (
                "gui_send_message",
                json!({"requestId":"r","threadId":"t","message":"hello"}),
            ),
            ("gui_read_conversation", json!({"threadId":"t"})),
            ("gui_list_running_conversations", json!({})),
        ] {
            let mut params = json!({"name":name,"arguments":arguments});
            assert!(HostConversationTool::try_from(params.clone()).is_ok());
            params["arguments"]["deviceId"] = json!("third-computer");
            assert!(HostConversationTool::try_from(params).is_err());
        }
        for name in ["gui_browser_use", "gui_ssh_execute", "gui_list_computers"] {
            assert!(HostConversationTool::try_from(json!({"name":name})).is_err());
        }
        assert!(HostConversationTool::try_from(json!({
            "name":"gui_send_message","arguments":{"threadId":"t","message":"no receipt"}
        }))
        .is_err());
    }
}

//! Native attached threads share Codex's history prefix without exposing it as side-chat turns.
use super::{
    error::{GuiError, Result},
    model_settings::Effort,
    protocol::{self, AccessMode, GuiRequest},
};
use serde::Deserialize;
use serde_json::{json, Value};

const HISTORY_PAGE: u32 = 12;
const LIST_PAGE: u32 = 30;
const TITLE_CHARS: usize = 48;
const INSTRUCTIONS: &str =
    "This is a side question about the main conversation. Answer the user's \
    question directly using the inherited context. Do not continue the main task, change files, \
    use tools, or send messages to other conversations.";

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Request {
    pub(super) thread_id: String,
    #[serde(flatten)]
    pub(super) action: Action,
}

#[derive(Debug, Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(super) enum Action {
    List {
        cursor: Option<String>,
    },
    Create {
        model: Option<String>,
        cwd: Option<String>,
    },
    Read {
        side_id: String,
        cursor: Option<String>,
    },
    Send {
        side_id: String,
        text: String,
        model: Option<String>,
        effort: Option<Effort>,
    },
    Interrupt {
        side_id: String,
        turn_id: String,
    },
}

impl Request {
    pub(super) fn validate(&self) -> Result<()> {
        protocol::id(&self.thread_id)?;
        match &self.action {
            Action::List { cursor } | Action::Read { cursor, .. } => {
                if cursor.as_ref().is_some_and(|s| s.len() > 4096) {
                    return Err(GuiError::InvalidRequest);
                }
            }
            Action::Create { model, .. } | Action::Send { model, .. } => {
                if let Some(model) = model {
                    if model.trim().is_empty()
                        || model.len() > 200
                        || model.chars().any(char::is_control)
                    {
                        return Err(GuiError::InvalidRequest);
                    }
                }
            }
            Action::Interrupt { turn_id, .. } => protocol::id(turn_id)?,
        }
        if let Some(child) = self.action.child() {
            protocol::id(child)?;
            if child == self.thread_id {
                return Err(GuiError::InvalidRequest);
            }
        }
        Ok(())
    }
}

impl Action {
    pub(super) fn child(&self) -> Option<&str> {
        match self {
            Self::List { .. } | Self::Create { .. } => None,
            Self::Read { side_id, .. }
            | Self::Send { side_id, .. }
            | Self::Interrupt { side_id, .. } => Some(side_id),
        }
    }
}

/// A CLI that lacks this field may silently ignore attachToSource and create an ordinary fork.
pub(super) fn supported(thread: &Value, parent: &str) -> bool {
    thread["id"] == parent
        && thread["historyMode"] == "paginated"
        && thread.get("attachedToThreadId") == Some(&Value::Null)
        && thread["ephemeral"] != true
}

pub(super) fn belongs_to(thread: &Value, parent: &str) -> bool {
    thread["attachedToThreadId"] == parent
        && thread["id"]
            .as_str()
            .is_some_and(|id| id != parent && protocol::id(id).is_ok())
}

pub(super) fn thread_params(id: &str, model: Option<&str>) -> Value {
    json!({
        "threadId": id, "excludeTurns": true, "model": model, "sandbox": "read-only",
        "approvalPolicy": "never", "developerInstructions": INSTRUCTIONS,
        "config": { "features.shell_tool": false, "features.apply_patch_freeform": false,
            "features.multi_agent": false, "features.multi_agent_v2": false, "features.hooks": false,
            "features.plugins": false, "features.apps": false, "features.code_mode": false,
            "features.shell_snapshot": false, "features.view_image": false,
            "features.image_generation": false, "features.memories": false, "features.goals": false,
            "features.skill_mcp_dependency_install": false, "tools.experimental_request_user_input.enabled": false,
            "web_search": "disabled" }
    })
}

/// Sandbox settings alone do not prevent an external MCP tool from making changes.
/// Scope overrides to this attached thread, including servers added since the last resume.
pub(super) fn disable_servers(params: &mut Value, effective: &Value) -> Result<()> {
    let servers = &effective["config"]["mcp_servers"];
    if servers.is_null() && effective["config"].is_object() {
        return Ok(());
    }
    for name in servers.as_object().ok_or(GuiError::Rpc)?.keys() {
        if name.is_empty()
            || !name
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
        {
            return Err(GuiError::InvalidRequest);
        }
        params["config"][format!("mcp_servers.{name}.enabled")] = false.into();
    }
    Ok(())
}

pub(super) fn fork_params(parent: &str, model: Option<&str>, cwd: Option<String>) -> Value {
    let mut params = thread_params(parent, model);
    // lastTurnId requires an idle turn. Omitting it captures the current prefix even during a reply.
    params["attachToSource"] = true.into();
    params["threadSource"] = "remoteai-side-chat".into();
    params["cwd"] = json!(cwd);
    params
}

pub(super) fn list_params(parent: &str, cursor: Option<String>) -> Value {
    json!({"attachedToThreadId":parent, "modelProviders":[], "archived":false,
        "sortKey":"updated_at", "limit":LIST_PAGE, "cursor":cursor})
}

pub(super) fn turns_params(child: &str, cursor: Option<String>) -> Value {
    json!({"threadId":child, "itemsView":"full", "sortDirection":"desc",
        "deferImages":true, "limit":HISTORY_PAGE, "cursor":cursor})
}

pub(super) fn turn_params(
    child: String,
    text: String,
    model: Option<String>,
    effort: Option<Effort>,
) -> Result<Value> {
    let (_, mut params) = GuiRequest::Send {
        thread_id: child,
        transfer_mode: Default::default(),
        text,
        images: vec![],
        skills: vec![],
        attachments: vec![],
        model,
        effort,
        cwd: None,
        access: Some(AccessMode::ReadOnly),
    }
    .into_rpc()?;
    params["approvalPolicy"] = "never".into();
    params["environments"] = json!([]);
    Ok(params)
}

pub(super) fn title(text: &str) -> String {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(TITLE_CHARS)
        .collect()
}

pub(super) fn list_page(parent: &str, result: &Value) -> Result<Value> {
    let rows = result["data"].as_array().ok_or(GuiError::Rpc)?;
    let chats: Vec<_> = rows
        .iter()
        .filter(|t| belongs_to(t, parent))
        .map(|t| json!({"id":t["id"], "name":t["name"], "updatedAt":t["updatedAt"]}))
        .collect();
    Ok(json!({"supported":true, "data":chats, "nextCursor":result["nextCursor"]}))
}

/// Keep command output, tool payloads and other unrelated fields off the side-chat transport.
pub(super) fn text_only(turn: &mut Value) {
    if let Some(items) = turn["items"].as_array_mut() {
        items.retain(|item| matches!(item["type"].as_str(), Some("userMessage" | "agentMessage")));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_explicitly_supported_top_level_threads_can_be_sources() {
        let mut thread = json!({"id":"p","historyMode":"paginated"});
        assert!(!supported(&thread, "p"));
        thread["attachedToThreadId"] = Value::Null;
        assert!(supported(&thread, "p"));
        thread["historyMode"] = "legacy".into();
        assert!(!supported(&thread, "p"));
        assert!(!belongs_to(&thread, "p"));
    }

    #[test]
    fn forged_or_unrelated_thread_ids_never_target_the_parent() {
        for action in ["send", "read", "interrupt"] {
            let query: GuiRequest = serde_json::from_value(json!({"operation":"sideChat",
                "threadId":"p","action":action,"sideId":"p","text":"q","turnId":"turn"}))
            .unwrap();
            let GuiRequest::SideChat(req) = query else {
                panic!()
            };
            assert!(req.validate().is_err());
        }
        let page = list_page(
            "p",
            &json!({"data":[
                {"id":"a","attachedToThreadId":"p","preview":"parent content"},
                {"id":"b","attachedToThreadId":"another"}, {"id":"p"}, {"id":"c","forkedFromId":"p"}
            ]}),
        )
        .unwrap();
        assert_eq!(page["data"].as_array().unwrap().len(), 1);
        assert_eq!(page["data"][0]["id"], "a");
        assert!(page["data"][0].get("preview").is_none());
    }

    #[test]
    fn side_chat_disables_configured_tools_without_changing_host_settings() {
        let effective =
            json!({"config":{"mcp_servers":{"codex_gui":{"enabled":true},"another-tool":{}}}});
        let mut params = thread_params("child", None);
        disable_servers(&mut params, &effective).unwrap();
        assert_eq!(params["config"]["mcp_servers.codex_gui.enabled"], false);
        assert_eq!(params["config"]["mcp_servers.another-tool.enabled"], false);
        assert_eq!(params["config"]["features.plugins"], false);
        assert_eq!(
            effective["config"]["mcp_servers"]["codex_gui"]["enabled"],
            true
        );
        assert!(disable_servers(
            &mut params,
            &json!({"config":{"mcp_servers":{"bad.name":{}}}})
        )
        .is_err());
        assert!(disable_servers(&mut params, &json!({})).is_err());
    }

    #[test]
    fn side_questions_are_read_only_and_cannot_be_blank() {
        let fork = fork_params("parent", None, None);
        assert_eq!(fork["attachToSource"], true);
        assert!(fork.get("lastTurnId").is_none());
        assert!(fork.get("deferGoalContinuation").is_none());
        assert!(turn_params("id".into(), " ".into(), None, None).is_err());
        let turn = turn_params("id".into(), "question".into(), None, None).unwrap();
        assert_eq!(turn["sandboxPolicy"]["type"], "readOnly");
        assert_eq!(turn["approvalPolicy"], "never");
        assert_eq!(turn["environments"], json!([]));
    }
}

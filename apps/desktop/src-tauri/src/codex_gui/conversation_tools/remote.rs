use serde_json::{json, Value};
use tauri::AppHandle;

use super::{protocol::Tool, remote_copy, Error, Result};
use crate::cloud::{codex_gui_devices, GuiCloudIdentity, GuiDevice};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Failure {
    SignIn,
    Missing,
    Offline,
    Unavailable,
    Unsupported,
    Timeout,
    Unconfirmed,
}

pub(super) async fn list(app: AppHandle, params: &Value) -> Result<Value> {
    if params
        .get("arguments")
        .is_some_and(|args| !args.as_object().is_some_and(serde_json::Map::is_empty))
    {
        return Err(Error::Invalid);
    }
    let directory = match codex_gui_devices(app).await {
        Ok(directory) => directory,
        Err(error) => return Ok(json!({"error":error})),
    };
    if directory.identity.is_none() {
        return Ok(json!({"error":remote_copy::message(Failure::SignIn)}));
    }
    let computers = directory.devices.iter().map(|pc| {
        json!({"deviceId":pc.device_id, "name":pc.name, "platform":pc.platform, "online":pc.online})
    }).collect::<Vec<_>>();
    Ok(json!({"computers":computers}))
}

fn target(
    identity: Option<GuiCloudIdentity>,
    devices: &[GuiDevice],
    id: &str,
) -> std::result::Result<GuiCloudIdentity, Failure> {
    let identity = identity.ok_or(Failure::SignIn)?;
    let pc = devices
        .iter()
        .find(|pc| pc.device_id == id)
        .ok_or(Failure::Missing)?;
    if !pc.online {
        return Err(Failure::Offline);
    }
    Ok(identity)
}

/// Pass only resolved choices. The destination owns policy checks, cwd and receipts.
fn payload(params: &Value, tool: &Tool) -> Value {
    let arguments = params
        .get("arguments")
        .cloned()
        .unwrap_or_else(|| json!({}));
    let mut call = json!({"name":params["name"], "arguments":arguments});
    if let Tool::Mutate(super::protocol::Mutation::Create(args)) = tool {
        if let Some(access) = args.inherited_access {
            call["inheritedAccess"] = json!(access);
        }
        if let Some(caller) = &args.caller {
            call["_meta"] = json!({"x-codex-turn-metadata":{"model":caller.model,"reasoning_effort":caller.effort}});
        }
    }
    call
}

pub(super) async fn call(app: AppHandle, id: String, params: &Value, tool: &Tool) -> Result<Value> {
    let identity = match codex_gui_devices(app.clone()).await {
        Ok(directory) => match target(directory.identity, &directory.devices, &id) {
            Ok(identity) => identity,
            Err(cause) => return Ok(json!({"deviceId":id,"error":remote_copy::message(cause)})),
        },
        Err(error) => return Ok(json!({"deviceId":id,"error":error})),
    };
    let response = crate::remote_chat::conversation_tools::request(
        &app,
        identity,
        id.clone(),
        payload(params, tool),
    )
    .await;
    let mut value = match response {
        Ok(value) => checked_response(value, tool)?,
        Err(error) => failure_response(&error, tool),
    };
    value["deviceId"] = json!(id);
    Ok(value)
}

fn checked_response(value: Value, tool: &Tool) -> Result<Value> {
    let Tool::Mutate(mutation) = tool else {
        return value.is_object().then_some(value).ok_or(Error::Invalid);
    };
    let matches_request = value["requestId"].as_str() == Some(mutation.request_id());
    let valid_receipt = match value["status"].as_str() {
        Some("unknown" | "failed") => true,
        Some("sent" | "steered") => {
            let thread = value["threadId"].as_str().filter(|id| !id.is_empty());
            let expected_thread = match mutation {
                super::protocol::Mutation::Create(_) => {
                    thread.is_some() && value["status"] == "sent"
                }
                super::protocol::Mutation::Send(args) => thread == Some(args.thread_id.as_str()),
            };
            expected_thread && value["turnId"].as_str().is_some_and(|id| !id.is_empty())
        }
        _ => false,
    };
    if matches_request && valid_receipt {
        return Ok(value);
    }
    Ok(failure_response("REMOTE_CONVERSATION_UNKNOWN", tool))
}

fn failure_response(error: &str, tool: &Tool) -> Value {
    let cause = match error {
        "REMOTE_CONVERSATION_UNAVAILABLE" => Failure::Unavailable,
        "REMOTE_CONVERSATION_UNSUPPORTED" => Failure::Unsupported,
        "REMOTE_CONVERSATION_TIMEOUT" => Failure::Timeout,
        "REMOTE_CONVERSATION_UNKNOWN" => Failure::Unconfirmed,
        _ => return json!({"error":error}),
    };
    let mut value = json!({"error":remote_copy::message(cause)});
    if let (Failure::Unconfirmed, Tool::Mutate(mutation)) = (cause, tool) {
        value["status"] = json!("unknown");
        value["requestId"] = json!(mutation.request_id());
        if let super::protocol::Mutation::Send(args) = mutation {
            value["threadId"] = json!(args.thread_id);
        }
    }
    value
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::codex_gui::conversation_tools::protocol;

    #[test]
    fn offline_responses_follow_the_current_interface_language() {
        use crate::storage::{with_interface_language, InterfaceLanguage::*};
        let messages = [Zh, En, Ru, Ja].map(|language| {
            with_interface_language(language, || remote_copy::message(Failure::Offline))
        });
        assert_eq!(
            messages
                .into_iter()
                .collect::<std::collections::HashSet<_>>()
                .len(),
            4
        );
    }

    #[test]
    fn targets_only_the_exact_online_id_of_the_authenticated_account() {
        let identity = GuiCloudIdentity {
            base_url: "https://test.invalid".into(),
            user_id: "a".into(),
        };
        let devices = serde_json::from_value::<Vec<GuiDevice>>(json!([
            {"deviceId":"left","name":"Desk","online":false,"platform":"Windows"},
            {"deviceId":"right","name":"Desk","online":true,"platform":"Linux"}
        ]))
        .unwrap();
        assert_eq!(target(None, &devices, "right").err(), Some(Failure::SignIn));
        assert_eq!(
            target(Some(identity.clone()), &devices, "Desk").err(),
            Some(Failure::Missing)
        );
        assert_eq!(
            target(Some(identity.clone()), &devices, "left").err(),
            Some(Failure::Offline)
        );
        assert_eq!(
            target(Some(identity), &devices, "right").unwrap().user_id,
            "a"
        );
    }

    #[test]
    fn remote_calls_keep_only_inherited_model_choices_and_the_original_arguments() {
        let mut params = json!({"name":"gui_create_conversation", "arguments":{
            "deviceId":"office","requestId":"original","message":"work","cwd":"/remote/project"
        }, "_meta":{"hidden":"private","x-codex-turn-metadata":{
            "model":"caller-model","reasoning_effort":"high","thread_id":"local-thread","other":"private"}}});
        assert_eq!(
            protocol::route(&mut params).unwrap().as_deref(),
            Some("office")
        );
        let tool = protocol::parse(&params).unwrap();
        let expected = json!({"name":"gui_create_conversation","arguments":{
            "requestId":"original","message":"work","cwd":"/remote/project"
        },"_meta":{"x-codex-turn-metadata":{"model":"caller-model","reasoning_effort":"high"}}});
        assert_eq!(payload(&params, &tool), expected);
    }

    #[test]
    fn only_the_resolved_mode_crosses_computers() {
        let params = json!({"name":"gui_create_conversation","arguments":{"requestId":"x","message":"hi"},
            "inheritedAccess":"danger-full-access",
            "_meta":{"x-codex-turn-metadata":{"thread_id":"private","sandbox_mode":"danger-full-access"}}});
        let mut tool = protocol::parse(&params).unwrap();
        assert!(payload(&params, &tool).get("inheritedAccess").is_none());
        let Tool::Mutate(protocol::Mutation::Create(args)) = &mut tool else {
            panic!()
        };
        args.inherited_access = Some(crate::codex_gui::protocol::AccessMode::ReadOnly);
        assert_eq!(
            payload(&params, &tool),
            json!({"name":"gui_create_conversation",
            "arguments":{"requestId":"x","message":"hi"},"inheritedAccess":"read-only"})
        );
    }

    #[test]
    fn only_uncertain_writes_report_an_unknown_send() {
        let send = protocol::parse(&json!({"name":"gui_send_message","arguments":{
            "requestId":"same","threadId":"remote-thread","message":"follow up"
        }}))
        .unwrap();
        let unknown = failure_response("REMOTE_CONVERSATION_UNKNOWN", &send);
        assert_eq!(unknown["status"], "unknown");
        assert_eq!(unknown["requestId"], "same");
        assert_eq!(unknown["threadId"], "remote-thread");
        for wrong_reply in [
            Value::Null,
            json!({"status":"sent","threadId":"another","turnId":"turn","requestId":"same"}),
            json!({"status":"sent","threadId":"remote-thread","requestId":"same"}),
        ] {
            assert_eq!(checked_response(wrong_reply, &send).unwrap(), unknown);
        }
        assert!(failure_response("REMOTE_CONVERSATION_UNAVAILABLE", &send)
            .get("status")
            .is_none());
        assert!(failure_response("REMOTE_CONVERSATION_TIMEOUT", &send)
            .get("status")
            .is_none());
        let read = protocol::parse(&json!({"name":"gui_list_running_conversations"})).unwrap();
        assert!(failure_response("REMOTE_CONVERSATION_TIMEOUT", &read)
            .get("status")
            .is_none());
    }
}

//! Read-only subscriptions use the same account and session checks as the terminal commands.
use crate::cloud::GuiCloudIdentity;
use crate::gui_terminal::workspace::{self, Request};
use serde_json::Value;
use std::{sync::Arc, time::Duration};
use tauri::{AppHandle, Manager};

const CLOSED: &str = "client.ssh.closed";

pub(super) fn supports(input: &Value) -> bool {
    match input["operation"].as_str() {
        Some("guiTerminalList") => input["cwd"].is_string(),
        Some("guiTerminalRead") => input["id"].is_string() && input["cursor"].is_u64(),
        Some("guiTerminalSshMonitor" | "guiLocalSshMonitor") => input["id"].is_string(),
        _ => false,
    }
}

pub(super) fn period(input: &Value) -> Duration {
    Duration::from_millis(match input["operation"].as_str() {
        Some("guiTerminalRead") => 100,
        Some("guiTerminalList") => 2000,
        _ => 1000,
    })
}

pub(super) async fn read(app: &AppHandle, input: &Value) -> Result<Value, String> {
    if !supports(input) {
        return Err(CLOSED.to_owned());
    }
    if input["operation"] == "guiLocalSshMonitor" {
        // Only the main Tauri window may subscribe here. Hosted SSH belongs to its own stream.
        let id = input["id"].as_str().ok_or(CLOSED)?;
        let sample = app
            .state::<Arc<csw_ssh_client::Client>>()
            .monitor(id)
            .await
            .map_err(|error| error.to_string())?;
        return serde_json::to_value(sample).map_err(|_| CLOSED.to_owned());
    }
    let identity: Option<GuiCloudIdentity> =
        serde_json::from_value(input["identity"].clone()).map_err(|_| CLOSED.to_owned())?;
    let request: Request = serde_json::from_value(input.clone()).map_err(|_| CLOSED.to_owned())?;
    match request {
        Request::Read { .. } | Request::List { .. } | Request::Monitor { .. } => {
            workspace::local(app.clone(), identity, request).await
        }
        _ => Err(CLOSED.to_owned()),
    }
}

pub(super) fn advance(input: &mut Value, data: &Value) -> bool {
    if input["operation"] != "guiTerminalRead" {
        return true;
    }
    let (Some(cursor), Some(events)) = (data["cursor"].as_u64(), data["events"].as_array()) else {
        return false;
    };
    input["cursor"] = cursor.into();
    data["found"] == true && !events.iter().any(|event| event["type"] == "exit")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_cursor_reads_and_read_only_tools_are_watchable() {
        assert!(supports(
            &json!({"operation": "guiTerminalList", "cwd": "project"})
        ));
        assert!(!supports(
            &json!({"operation": "guiTerminalWrite", "id": "term"})
        ));
        assert!(!supports(
            &json!({"operation": "guiTerminalRead", "id": "term"})
        ));
        let mut input = json!({"operation": "guiTerminalRead", "id": "term", "cursor": 0});
        assert!(supports(&input));
        assert!(advance(
            &mut input,
            &json!({"found": true, "cursor": 4, "events": []})
        ));
        assert_eq!(input["cursor"], 4);
        assert!(!advance(
            &mut input,
            &json!({"found": true, "cursor": 5, "events": [{"type": "exit"}]})
        ));
        assert!(!advance(
            &mut input,
            &json!({"found": false, "cursor": 0, "events": []})
        ));
    }
}

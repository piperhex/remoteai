//! Only Codex can rebuild its sampling request on a new client connection.
//! The proxy must never send the incomplete arguments as a completed action.
use super::{recovery, Value};

pub(super) const LIMIT: &str = "websocket_connection_limit_reached";

/// The CLI stamps each create, including retries, independently of the model
/// provider and User-Agent. This selects wire behavior, never authorization.
pub(super) fn supported(body: &Value) -> bool {
    body["client_metadata"]["x-codex-ws-stream-request-start-ms"]
        .as_str()
        .is_some_and(|value| value.parse::<u64>().is_ok())
}

pub(super) fn can_restart(body: &Value) -> bool {
    supported(body)
        && body["input"]
            .as_array()
            .is_some_and(|input| recovery::confirmed_results(input).is_some())
}

/// Codex dispatches local functions and custom tools on output_item.done.
/// Before that boundary only the CLI may discard a draft. Hosted tools can
/// execute before their first delta, so they always block a fresh request.
#[derive(Default)]
pub(super) enum Progress {
    #[default]
    Plain,
    Draft {
        index: u64,
        id: String,
        delta: &'static str,
    },
    Blocked,
}

impl Progress {
    pub(super) fn observe(&mut self, event: &Value, text_open: bool) {
        match self {
            Self::Plain if text_open && event["type"] == "response.output_item.added" => {
                *self = Self::Blocked;
            }
            Self::Plain if !recovery::safe_event(event) => {
                *self = draft(event).unwrap_or(Self::Blocked);
            }
            Self::Draft { index, id, delta } => {
                if event["type"] != *delta
                    || event["output_index"] != *index
                    || event["item_id"] != *id
                    || !event["delta"].is_string()
                {
                    *self = Self::Blocked;
                }
            }
            Self::Plain | Self::Blocked => {}
        }
    }

    pub(super) fn can_continue(&self) -> bool {
        matches!(self, Self::Plain)
    }

    pub(super) fn can_restart(&self) -> bool {
        !matches!(self, Self::Blocked)
    }
}

fn draft(event: &Value) -> Option<Progress> {
    if event["type"] != "response.output_item.added" {
        return None;
    }
    let item = &event["item"];
    let (field, delta) = match item["type"].as_str()? {
        "function_call" => ("arguments", "response.function_call_arguments.delta"),
        "custom_tool_call" => ("input", "response.custom_tool_call_input.delta"),
        _ => return None,
    };
    if item.get("status").is_some_and(|s| s != "in_progress")
        || item.get(field).is_some_and(|s| s != "")
        || item["call_id"].as_str()?.is_empty()
        || item["name"].as_str()?.is_empty()
    {
        return None;
    }
    let id = item["id"]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= super::MAX_ITEM_ID_BYTES)?;
    Some(Progress::Draft {
        index: event["output_index"].as_u64()?,
        id: id.into(),
        delta,
    })
}

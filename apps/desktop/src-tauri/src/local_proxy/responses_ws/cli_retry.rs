//! Only Codex can rebuild its sampling request on a new client connection.
//! The proxy must never send the incomplete arguments as a completed action.
use super::{recovery, Value};

#[cfg(test)]
mod tests;

pub(super) const LIMIT: &str = "websocket_connection_limit_reached";

/// Errors that would cause the CLI to reconstruct a request outside the recovery budget.
pub(super) fn invites_replay(event: &Value) -> bool {
    match event["type"].as_str() {
        Some("error") => event["status"].as_u64().is_some_and(|status| status >= 500),
        Some("response.failed") => {
            let error = &event["response"]["error"];
            error["code"] == "server_error" || error["type"] == "server_error"
        }
        _ => false,
    }
}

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
    Draft(Draft),
    // Only an acknowledged steer may discard this draft. It is never a retry checkpoint.
    Discarded,
    Blocked,
}

pub(super) struct Draft {
    index: u64,
    id: String,
    call_id: String,
    delta: &'static str,
}

impl Progress {
    pub(super) fn observe(&mut self, event: &Value, text_open: bool, acknowledged: bool) {
        match self {
            Self::Plain if text_open && event["type"] == "response.output_item.added" => {
                *self = Self::Blocked;
            }
            Self::Plain if !recovery::safe_event(event) => {
                *self = draft(event).unwrap_or(Self::Blocked);
            }
            Self::Draft(draft) => {
                if acknowledged && draft.discarded(event) {
                    *self = Self::Discarded;
                } else if event["type"] != draft.delta
                    || event["output_index"] != draft.index
                    || event["item_id"] != draft.id
                    || !event["delta"].is_string()
                    || !metadata_only(event)
                    || event.get("call_id").is_some_and(|id| id != &draft.call_id)
                {
                    *self = Self::Blocked;
                }
            }
            Self::Discarded if !trailing_metadata(event) => *self = Self::Blocked,
            Self::Plain | Self::Discarded | Self::Blocked => {}
        }
    }

    pub(super) fn can_continue(&self) -> bool {
        matches!(self, Self::Plain)
    }

    pub(super) fn can_restart(&self) -> bool {
        matches!(self, Self::Plain | Self::Draft(_))
    }

    pub(super) fn can_stop(&self, body: &Value) -> bool {
        self.can_continue() || (matches!(self, Self::Discarded) && can_restart(body))
    }
}

impl Draft {
    /// Providers can identify the interrupted item directly or include the item itself.
    /// Never accept conflicting identifiers, a completed call or a different tool type.
    fn discarded(&self, event: &Value) -> bool {
        if event["type"] != "response.output_item.interrupted" || !control_only(event) {
            return false;
        }
        let item = &event["item"];
        let ids = [event.get("item_id"), item.get("id")];
        let calls = [event.get("call_id"), item.get("call_id")];
        (event["output_index"] == self.index || ids.iter().any(Option::is_some))
            && event
                .get("output_index")
                .is_none_or(|value| value == self.index)
            && ids.into_iter().flatten().all(|value| value == &self.id)
            && calls
                .into_iter()
                .flatten()
                .all(|value| value == &self.call_id)
            && interrupted_tool(item, self.delta)
    }
}

fn interrupted_tool(item: &Value, delta: &str) -> bool {
    let expected = match delta {
        FUNCTION_DELTA => "function_call",
        CUSTOM_DELTA => "custom_tool_call",
        _ => return false,
    };
    item["error"].is_null()
        && (item.is_null() || item.is_object())
        && item.get("type").is_none_or(|value| value == expected)
        && item.get("status").is_none_or(|status| {
            matches!(
                status.as_str(),
                Some("interrupted" | "incomplete" | "in_progress")
            )
        })
}

fn trailing_metadata(event: &Value) -> bool {
    matches!(
        event["type"].as_str(),
        Some("response.metadata" | "responsesapi.websocket_timing")
    ) && metadata_only(event)
}

pub(super) fn metadata_only(event: &Value) -> bool {
    event["item"].is_null() && control_only(event)
}

fn control_only(event: &Value) -> bool {
    event["error"].is_null()
        && event["response"]["error"].is_null()
        && recovery::empty_output(event)
}

const FUNCTION_DELTA: &str = "response.function_call_arguments.delta";
const CUSTOM_DELTA: &str = "response.custom_tool_call_input.delta";

fn draft(event: &Value) -> Option<Progress> {
    if event["type"] != "response.output_item.added" || !control_only(event) {
        return None;
    }
    let item = &event["item"];
    let (field, delta) = match item["type"].as_str()? {
        "function_call" => ("arguments", FUNCTION_DELTA),
        "custom_tool_call" => ("input", CUSTOM_DELTA),
        _ => return None,
    };
    if !item["error"].is_null()
        || item.get("status").is_some_and(|s| s != "in_progress")
        || item.get(field).is_some_and(|s| s != "")
        || item["name"].as_str()?.is_empty()
    {
        return None;
    }
    let identifier = |key: &str| {
        item[key]
            .as_str()
            .filter(|s| !s.is_empty() && s.len() <= super::MAX_ITEM_ID_BYTES)
    };
    Some(Progress::Draft(Draft {
        index: event["output_index"].as_u64()?,
        id: identifier("id")?.into(),
        call_id: identifier("call_id")?.into(),
        delta,
    }))
}

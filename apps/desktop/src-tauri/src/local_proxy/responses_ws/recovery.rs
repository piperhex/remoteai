//! Recovery belongs to one downstream response.create. Only confirmed progress
//! can turn an interrupted submission into a new continuation.
use super::{conversation::Turn, *};

// Model protocol only. Never insert a user/developer item into conversation history.
const CONTINUE: &str = "The response stream was interrupted. Continue the existing task from the last \
    assistant text or tool result in the input. Do not repeat text already shown or rerun completed actions. \
    Check existing command sessions instead of starting their commands again.";

#[derive(Default)]
pub(super) struct Recovery {
    budget: RetryBudget,
    recovering: bool,
    offset: u64,
    continuing: bool,
    last_disconnect: Option<upstream::DisconnectReason>,
}

pub(super) enum Retry {
    Unsent,
    Stream(Checkpoint),
}

pub(super) struct Checkpoint {
    pub(super) items: Vec<Value>,
    pub(super) next_index: u64,
    pub(super) partial: bool,
    pub(super) reason: Option<upstream::DisconnectReason>,
}

impl Recovery {
    pub(super) fn new(budget: Option<RetryBudget>) -> Self {
        Self {
            budget: budget.unwrap_or_default(),
            ..Self::default()
        }
    }

    pub(super) fn recovering(&self) -> bool {
        self.recovering
    }

    pub(super) fn offset(&self) -> u64 {
        self.offset
    }

    pub(super) fn continuing(&self) -> bool {
        self.continuing
    }

    pub(super) fn last_disconnect(&self) -> Option<upstream::DisconnectReason> {
        self.last_disconnect
    }

    /// A retry consumes the same budget even if reconnecting fails before
    /// writing, or the next generation is interrupted a second time.
    pub(super) fn prepare(&mut self, turn: &mut Turn, retry: Retry) -> Option<Duration> {
        // A failed reconnect never started a new stream. Keep the reason why
        // this response was interrupted, even if the retry budget runs out.
        if let Retry::Stream(checkpoint) = &retry {
            self.last_disconnect = checkpoint.reason;
        }
        if self.budget.exhausted() {
            return None;
        }
        if let Retry::Stream(checkpoint) = retry {
            self.resume(turn, checkpoint)?;
        }
        let (attempt, delay) = self.budget.reserve()?;
        turn.previous = None;
        self.recovering = true;
        diagnostic_event(json!({
            "event":"responses_recovery_scheduled", "attempt":attempt,
            "delayMs":delay.as_millis(), "continuation":self.continuing
        }));
        Some(delay)
    }

    fn resume(&mut self, turn: &mut Turn, checkpoint: Checkpoint) -> Option<()> {
        let tools_complete = confirmed_results(turn.body["input"].as_array()?)?;
        let last_message = checkpoint
            .items
            .iter()
            .rev()
            .find(|item| item["type"] == "message");
        let has_progress = match last_message {
            Some(message) => checkpoint.partial || message["phase"] == "commentary",
            None => tools_complete || self.continuing,
        };
        if !has_progress {
            return None;
        }
        if !self.continuing {
            match &mut turn.body["instructions"] {
                Value::Null => turn.body["instructions"] = CONTINUE.into(),
                Value::String(text) => {
                    text.push_str("\n\n");
                    text.push_str(CONTINUE);
                }
                _ => return None,
            }
        }
        let input = turn.body["input"].as_array_mut()?;
        for mut item in checkpoint.items {
            if item["type"] == "message" {
                // Send the actual text, never a reference to an unstored partial item.
                let message = item.as_object_mut()?;
                message.remove("id");
                message.remove("status");
            }
            input.push(item);
        }
        self.offset = self.offset.checked_add(checkpoint.next_index)?;
        self.continuing = true;
        Some(())
    }
}

/// None means a tool may still be running. A result is a fresh checkpoint
/// only at the end of the input, never across a later user request.
pub(super) fn confirmed_results(input: &[Value]) -> Option<bool> {
    let mut pending = HashMap::new();
    let mut result = false;
    for item in input {
        let kind = item["type"].as_str().unwrap_or_default();
        let id = || item["call_id"].as_str().filter(|id| !id.is_empty());
        match kind {
            "function_call" | "custom_tool_call" | "tool_search_call" => {
                if pending.insert(id()?, kind).is_some() {
                    return None;
                }
                result = false;
            }
            "function_call_output" | "custom_tool_call_output" | "tool_search_output" => {
                let call = pending.remove(id()?)?;
                if !valid_result(call, kind, item) {
                    return None;
                }
                result = true;
            }
            "reasoning" => {}
            "message" if result && runtime_status(item) => {}
            _ if kind.ends_with("_call") && item["status"] != "completed" => return None,
            _ => result = false,
        }
    }
    pending.is_empty().then_some(result)
}

/// The CLI appends these status updates after tool results. Keep them in the
/// continuation, but never let an ordinary instruction inherit a checkpoint.
fn runtime_status(item: &Value) -> bool {
    if item["role"] != "developer"
        || !item["tool_calls"].is_null()
        || !item["function_call"].is_null()
        || item
            .get("status")
            .is_some_and(|status| status != "completed")
    {
        return false;
    }
    let Some([part]) = item["content"].as_array().map(Vec::as_slice) else {
        return false;
    };
    let Some(text) = part["text"]
        .as_str()
        .filter(|_| part["type"] == "input_text")
    else {
        return false;
    };
    if let Some(time) = text
        .strip_prefix("<current_time_reminder>It is ")
        .and_then(|t| t.strip_suffix(" UTC.</current_time_reminder>"))
    {
        return time.len() == "YYYY-MM-DD HH:MM:SS".len()
            && chrono::NaiveDateTime::parse_from_str(time, "%Y-%m-%d %H:%M:%S").is_ok();
    }
    text.strip_prefix("<command_sessions>")
        .and_then(|t| t.strip_suffix("</command_sessions>"))
        .is_some_and(command_status)
}

fn command_status(text: &str) -> bool {
    const EXITED: &str = "exited; poll to collect ";
    let ids = |list: &str| {
        list.split(' ')
            .all(|id| !id.is_empty() && id.bytes().all(|byte| byte.is_ascii_digit()))
    };
    if let Some(running) = text.strip_prefix("running ") {
        return match running.split_once(" | ") {
            Some((active, done)) => ids(active) && done.strip_prefix(EXITED).is_some_and(ids),
            None => ids(running),
        };
    }
    text == "none" || text.strip_prefix(EXITED).is_some_and(ids)
}

fn valid_result(call: &str, kind: &str, item: &Value) -> bool {
    if item
        .get("status")
        .is_some_and(|status| status != "completed")
    {
        return false;
    }
    match (call, kind) {
        ("function_call", "function_call_output")
        | ("custom_tool_call", "custom_tool_call_output") => {
            item["output"].is_string() || item["output"].is_array()
        }
        ("tool_search_call", "tool_search_output") => item["tools"].is_array(),
        _ => false,
    }
}

/// Fail closed on tool argument deltas, hosted tools, unknown items or events.
/// A later text fragment cannot prove that an earlier action finished.
pub(super) fn safe_event(event: &Value) -> bool {
    match event["type"].as_str() {
        Some(
            "response.created"
            | "response.in_progress"
            | "response.metadata"
            | "codex.response.metadata"
            | "codex.rate_limits"
            | "rate_limits.updated",
        ) => empty_output(event),
        Some("response.output_item.added" | "response.output_item.done") => {
            let item = &event["item"];
            item["type"] == "reasoning"
                || plain_message(item, event["type"] == "response.output_item.added")
        }
        Some("response.content_part.added" | "response.content_part.done") => {
            event["part"]["type"] == "output_text"
        }
        Some(
            "response.output_text.delta"
            | "response.output_text.done"
            | "response.reasoning_summary_part.added"
            | "response.reasoning_summary_part.done"
            | "response.reasoning_summary_text.delta"
            | "response.reasoning_summary_text.done"
            | "response.reasoning_text.delta"
            | "response.reasoning_text.done",
        ) => true,
        _ => false,
    }
}

pub(super) fn empty_output(event: &Value) -> bool {
    [event.get("output"), event.pointer("/response/output")]
        .into_iter()
        .flatten()
        .all(|items| items.is_null() || items.as_array().is_some_and(Vec::is_empty))
}

pub(super) fn plain_message(item: &Value, opening: bool) -> bool {
    item["type"] == "message"
        && item["role"] == "assistant"
        && item["tool_calls"].is_null()
        && item["function_call"].is_null()
        && match &item["content"] {
            Value::Null => opening,
            Value::Array(parts) if opening => parts.is_empty(),
            Value::Array(parts) => {
                !parts.is_empty()
                    && parts
                        .iter()
                        .all(|part| part["type"] == "output_text" && part["text"].is_string())
            }
            _ => false,
        }
}

#[cfg(test)]
mod tests;

//! Only the latest completed response can anchor a delta. Never trust an ID from
//! another socket, and never trim an image or tool result to fit a memory budget.
use super::{transport::Transport, Value, MAX_MESSAGE};
use serde_json::json;

#[derive(Default)]
pub(super) struct Conversation {
    history: Option<History>,
    pub(super) transport: Transport,
}

struct History {
    id: String,
    input: Vec<Value>,
    bytes: usize,
}

pub(super) struct Turn {
    pub(super) body: Value,
    pub(super) previous: Option<String>,
    pub(super) prewarm: bool,
}

impl Conversation {
    pub(super) fn prepare(&self, text: &str) -> Result<Option<Turn>, &'static str> {
        let mut body: Value = serde_json::from_str(text).map_err(|_| "invalid_json")?;
        let object = body.as_object_mut().ok_or("invalid_request")?;
        match object.remove("type").as_ref().and_then(Value::as_str) {
            Some("response.create") => {}
            // The read loop finishes relaying each response before reading the next frame.
            // A steering interrupt is already stale here. Replying would fail the next create.
            Some("response.processed" | "response.interrupt") => return Ok(None),
            _ => return Err("unsupported_event"),
        }
        let prewarm = match object.remove("generate") {
            Some(Value::Bool(generate)) => !generate,
            None => false,
            _ => return Err("invalid_generate"),
        };
        let previous = match object.remove("previous_response_id") {
            None | Some(Value::Null) => None,
            Some(Value::String(id)) if !id.is_empty() => Some(id),
            _ => return Err("invalid_previous_response_id"),
        };
        let delta = match object.remove("input") {
            Some(Value::Array(items)) => items,
            Some(Value::String(text)) => vec![json!({"role":"user", "content": text})],
            None => Vec::new(),
            _ => return Err("invalid_input"),
        };
        let mut full = self.prefix(previous.as_deref(), text.len())?;
        full.extend(delta);
        object.insert("input".into(), Value::Array(full));
        object.insert("stream".into(), true.into());
        Ok(Some(Turn {
            body,
            previous,
            prewarm,
        }))
    }

    fn prefix(&self, previous: Option<&str>, bytes: usize) -> Result<Vec<Value>, &'static str> {
        let Some(id) = previous else {
            return Ok(Vec::new());
        };
        let history = self
            .history
            .as_ref()
            .filter(|entry| entry.id == id)
            .ok_or("previous_response_not_found")?;
        if history.bytes.saturating_add(bytes) > MAX_MESSAGE {
            return Err("context_length_exceeded");
        }
        Ok(history.input.clone())
    }

    pub(super) fn commit(&mut self, mut turn: Turn, id: String, output: Vec<Value>) {
        let Value::Array(mut input) = turn.body["input"].take() else {
            return;
        };
        self.transport.completed(&id, &output);
        input.extend(output);
        let bytes = input
            .iter()
            .map(|item| item.to_string().len() + 1)
            .sum::<usize>();
        self.history = (bytes <= MAX_MESSAGE).then_some(History { id, input, bytes });
    }
}

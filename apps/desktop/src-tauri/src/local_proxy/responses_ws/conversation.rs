//! Only the latest completed or intentionally interrupted response can anchor a delta. Never trust an ID from
//! another socket, and never trim an image or tool result to fit a memory budget.
use super::{client::Incoming, relay, transport::Transport, Downstream, Value, MAX_MESSAGE};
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
    // Reconnects can dispatch this turn again after the user changes speed.
    pub(super) tier_override: Option<super::ProxyServiceTier>,
    pub(super) previous: Option<String>,
    pub(super) prewarm: bool,
}

impl Conversation {
    pub(super) fn prepare(
        &self,
        frame: Incoming,
        tier_override: Option<super::ProxyServiceTier>,
    ) -> Result<Turn, &'static str> {
        let mut body = frame.body?;
        let object = body.as_object_mut().ok_or("invalid_request")?;
        if object.remove("type").as_ref().and_then(Value::as_str) != Some("response.create") {
            return Err("unsupported_event");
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
        let mut full = self.prefix(previous.as_deref(), frame.bytes)?;
        full.extend(delta);
        object.insert("input".into(), Value::Array(full));
        object.insert("stream".into(), true.into());
        Ok(Turn {
            body,
            tier_override,
            previous,
            prewarm,
        })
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
        self.transport.completed(&id, input.len(), &output);
        input.extend(output);
        let bytes = input
            .iter()
            .map(|item| item.to_string().len() + 1)
            .sum::<usize>();
        self.history = (bytes <= MAX_MESSAGE).then_some(History { id, input, bytes });
    }

    /// If the old wire is gone, close the visible response locally. The next
    /// create must rebuild its full input and cannot resume the old generation.
    pub(super) fn stopped(
        &mut self,
        client: &Downstream,
        turn: Turn,
        stopped: relay::Stopped,
    ) -> relay::Result<()> {
        self.transport = Transport::default();
        let id = client
            .visible_id()?
            .ok_or(tungstenite::Error::ConnectionClosed)?;
        client.control.record("local");
        if !stopped.acknowledged {
            client.send(&json!({"type":"response.interrupt.accepted", "response_id":id}))?;
        }
        client.send(&json!({"type":"response.incomplete","response":{
            "id":id, "status":"incomplete","incomplete_details":{"reason":"interrupted"}
        }}))?;
        self.commit(turn, id, stopped.items);
        Ok(())
    }
}

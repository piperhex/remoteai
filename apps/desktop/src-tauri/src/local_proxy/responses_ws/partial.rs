//! Codex persists assistant messages on output_item.done, not on text deltas.
//! Retain only a single plain text item for a possible interrupted transcript.
use serde_json::{json, Value};

// This is a best-effort copy. Large or multipart messages still stream unchanged.
const MAX_PARTIAL_BYTES: usize = 1024 * 1024;
const MAX_ITEM_ID_BYTES: usize = 256;

#[derive(Default)]
pub(super) struct PartialText(Option<Message>);

struct Message {
    index: u64,
    id: String,
    phase: Option<String>,
    text: String,
    bare_opening: bool,
}

impl PartialText {
    /// Only a validated opening with no subsequent event can be discarded.
    /// A failed capture (mismatched parts or oversized text) is not an empty message.
    pub(super) fn bare_opening(&self) -> bool {
        self.0.as_ref().is_some_and(|item| item.bare_opening)
    }

    pub(super) fn observe(&mut self, event: &Value) {
        if let Some(item) = &mut self.0 {
            item.bare_opening = false;
        }
        match event["type"].as_str() {
            Some("response.output_item.added") => self.0 = Message::start(event),
            Some("response.output_item.done" | "response.created") => self.0 = None,
            Some("response.content_part.added" | "response.content_part.done") => {
                if event["part"]["type"] != "output_text"
                    || self.0.as_ref().is_some_and(|item| !item.matches(event))
                {
                    self.0 = None;
                }
            }
            Some("response.output_text.delta") => {
                let Some(item) = &mut self.0 else { return };
                if item.append(event).is_none() {
                    self.0 = None;
                }
            }
            _ => {}
        }
    }

    // The transcript and a safe continuation can retain this text, but the
    // interrupted response itself can never anchor a delta or complete a tool.
    pub(super) fn interrupted(self) -> Option<Value> {
        let message = self.0.filter(|item| !item.text.is_empty())?;
        let mut item = json!({
            "type":"message", "role":"assistant", "id":message.id, "status":"incomplete",
            "content":[{"type":"output_text", "text":message.text, "annotations":[]}]
        });
        if let Some(phase) = message.phase {
            item["phase"] = phase.into();
        }
        Some(json!({"type":"response.output_item.done", "output_index":message.index, "item":item}))
    }
}

impl Message {
    fn start(event: &Value) -> Option<Self> {
        let item = &event["item"];
        if !super::recovery::plain_message(item, true) {
            return None;
        }
        let id = item["id"]
            .as_str()
            .filter(|id| !id.is_empty() && id.len() <= MAX_ITEM_ID_BYTES)?;
        Some(Self {
            index: event["output_index"].as_u64()?,
            id: id.to_owned(),
            phase: item["phase"]
                .as_str()
                .filter(|p| matches!(*p, "commentary" | "final_answer"))
                .map(str::to_owned),
            text: String::new(),
            bare_opening: item["content"].as_array().is_some_and(Vec::is_empty)
                && item
                    .get("status")
                    .is_none_or(|status| status == "in_progress"),
        })
    }

    fn matches(&self, event: &Value) -> bool {
        event["item_id"] == self.id
            && event["output_index"] == self.index
            && event["content_index"] == 0
    }

    fn append(&mut self, event: &Value) -> Option<()> {
        if !self.matches(event) {
            return None;
        }
        let delta = event["delta"].as_str()?;
        if self.text.len().saturating_add(delta.len()) > MAX_PARTIAL_BYTES {
            return None;
        }
        self.text.push_str(delta);
        Some(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn partial(kind: &str) -> PartialText {
        let mut text = PartialText::default();
        text.observe(
            &json!({"type":"response.output_item.added", "output_index":0,
            "item":{"id":"one","type":kind,"role":"assistant"}}),
        );
        text.observe(&delta());
        text
    }

    fn delta() -> Value {
        json!({"type":"response.output_text.delta", "item_id":"one", "output_index":0,
            "content_index":0, "delta":"fragment"})
    }

    #[test]
    fn only_a_validated_message_before_any_content_is_a_bare_opening() {
        let opening = json!({"type":"response.output_item.added","output_index":0,
            "item":{"id":"one","type":"message","role":"assistant","content":[]}});
        let mut text = PartialText::default();
        text.observe(&opening);
        assert!(text.bare_opening());
        text.observe(
            &json!({"type":"response.content_part.added","item_id":"one",
            "output_index":0,"content_index":0,"part":{"type":"output_text","text":""}}),
        );
        assert!(!text.bare_opening());
        for (key, value) in [
            ("id", json!("")),
            ("status", json!("completed")),
            (
                "content",
                json!([{"type":"output_text","text":"already visible"}]),
            ),
            ("tool_calls", json!([{"id":"pending"}])),
        ] {
            let mut event = opening.clone();
            event["item"][key] = value;
            text.observe(&event);
            assert!(!text.bare_opening());
        }
    }

    #[test]
    fn never_finalize_tools_reasoning_or_completed_items_on_disconnect() {
        for kind in ["function_call", "custom_tool_call", "reasoning"] {
            assert!(partial(kind).interrupted().is_none());
        }
        let mut complete = partial("message");
        complete.observe(&json!({"type":"response.output_item.done", "output_index":0}));
        assert!(complete.interrupted().is_none());
    }

    #[test]
    fn never_join_unrelated_parts_or_keep_a_truncated_copy() {
        for (key, value) in [
            ("item_id", json!("two")),
            ("content_index", json!(1)),
            ("output_index", json!(1)),
            ("delta", Value::String("x".repeat(MAX_PARTIAL_BYTES))),
        ] {
            let mut text = partial("message");
            let mut event = delta();
            event[key] = value;
            text.observe(&event);
            text.observe(&delta());
            assert!(!text.bare_opening());
            assert!(text.interrupted().is_none());
        }
        let mut text = partial("message");
        text.observe(
            &json!({"type":"response.content_part.added", "item_id":"one", "output_index":0,
            "content_index":1, "part":{"type":"output_text","text":""}}),
        );
        assert!(text.interrupted().is_none());
    }
}

//! Codex can report a failed image item with no failure text even when the enclosing turn succeeds.
//! Retain only a bounded set of reason codes, never prompts, image bytes or upstream error bodies.
use super::{UpstreamPayload, *};
use crate::codex_gui::GuiState;

const MAX_FAILURES: usize = 128;
const MAX_ID_BYTES: usize = 256;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Reason {
    Unavailable,
    Auth,
    Access,
    Unsupported,
    Limit,
    Invalid,
    Temporary,
    Failed,
}

fn classify(result: &Result<UpstreamPayload, String>) -> Option<Reason> {
    match result {
        Ok(response) if status_ok(response.status) => None,
        Ok(response) => Some(match response.status {
            400 | 413 | 415 | 422 => Reason::Invalid,
            401 => Reason::Auth,
            403 => Reason::Access,
            404 | 405 | 501 => Reason::Unsupported,
            402 | 429 => Reason::Limit,
            408 | 500..=599 => Reason::Temporary,
            _ => Reason::Failed,
        }),
        Err(message) => Some(match message.as_str() {
            "client.imageGeneration.unavailable" | "client.imageGeneration.load" => {
                Reason::Unavailable
            }
            "client.imageGeneration.invalid" => Reason::Invalid,
            "Select a non-Agent Identity OAuth account for image generation"
            | "This endpoint only supports new responses" => Reason::Unsupported,
            _ => Reason::Failed,
        }),
    }
}

#[derive(Default)]
pub(super) struct ImageErrors(Mutex<VecDeque<Failure>>);

struct Failure {
    turn: String,
    item: Option<String>,
    reason: Reason,
}

impl ImageErrors {
    fn push(&self, turn: &str, reason: Reason) {
        if turn.is_empty() || turn.len() > MAX_ID_BYTES {
            return;
        }
        let Ok(mut entries) = self.0.lock() else {
            return;
        };
        if entries.len() == MAX_FAILURES {
            entries.pop_front();
        }
        entries.push_back(Failure {
            turn: turn.to_owned(),
            item: None,
            reason,
        });
    }

    // Image requests carry the turn ID only. Bind the reason when the matching tool finishes,
    // then reuse that item ID for subsequent history reads and repeated completion notifications.
    fn annotate(&self, turn: &str, item: &mut Value, live: bool) {
        if item["type"] != "imageGeneration" || item["status"] != "failed" {
            return;
        }
        let Some(id) = item["id"]
            .as_str()
            .filter(|id| !id.is_empty() && id.len() <= MAX_ID_BYTES)
        else {
            return;
        };
        let Ok(mut entries) = self.0.lock() else {
            return;
        };
        let exact = entries
            .iter()
            .position(|e| e.turn == turn && e.item.as_deref() == Some(id));
        let index = exact.or_else(|| {
            if !live {
                return None;
            }
            entries
                .iter()
                .position(|e| e.turn == turn && e.item.is_none())
        });
        if let Some(index) = index {
            let entry = &mut entries[index];
            entry.item.get_or_insert_with(|| id.to_owned());
            item["imageFailure"] = json!(entry.reason);
        }
    }

    fn annotate_turn(&self, turn: &mut Value) {
        let Some(id) = turn["id"].as_str().map(str::to_owned) else {
            return;
        };
        if let Some(items) = turn.get_mut("items").and_then(Value::as_array_mut) {
            for item in items {
                self.annotate(&id, item, false);
            }
        }
    }
}

pub(super) fn record<R: Runtime>(
    app: &tauri::AppHandle<R>,
    turn: Option<&str>,
    result: &Result<UpstreamPayload, String>,
) {
    if let (Some(turn), Some(reason), Some(state)) =
        (turn, classify(result), app.try_state::<GuiState>())
    {
        state.proxy.image_errors.push(turn, reason);
    }
}

pub(crate) fn annotate_event<R: Runtime>(
    app: &tauri::AppHandle<R>,
    method: &str,
    params: &mut Value,
) {
    if !matches!(method, "item/completed" | "turn/completed") {
        return;
    }
    let Some(state) = app.try_state::<GuiState>() else {
        return;
    };
    let errors = &state.proxy.image_errors;
    if method == "turn/completed" {
        if let Some(turn) = params.get_mut("turn") {
            errors.annotate_turn(turn);
        }
    } else if params["item"]["type"] == "imageGeneration" {
        if let Some(turn) = params["turnId"].as_str().map(str::to_owned) {
            errors.annotate(&turn, &mut params["item"], true);
        }
    }
}

pub(crate) fn annotate_history<R: Runtime>(app: &tauri::AppHandle<R>, data: &mut Value) {
    let Some(turns) = data
        .pointer_mut("/thread/turns")
        .and_then(Value::as_array_mut)
    else {
        return;
    };
    let Some(state) = app.try_state::<GuiState>() else {
        return;
    };
    for turn in turns {
        state.proxy.image_errors.annotate_turn(turn);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ignores_invalid_ids_and_discards_the_oldest_reason_at_capacity() {
        let errors = ImageErrors::default();
        errors.push("", Reason::Invalid);
        errors.push(&"x".repeat(MAX_ID_BYTES + 1), Reason::Invalid);
        assert!(errors.0.lock().unwrap().is_empty());
        for index in 0..=MAX_FAILURES {
            errors.push(&index.to_string(), Reason::Access);
        }
        let entries = errors.0.lock().unwrap();
        assert_eq!(entries.len(), MAX_FAILURES);
        assert_eq!(entries.front().unwrap().turn, "1");
    }

    #[test]
    fn maps_only_known_failures_and_leaves_success_alone() {
        for (status, reason) in [
            (200, None),
            (400, Some(Reason::Invalid)),
            (401, Some(Reason::Auth)),
            (403, Some(Reason::Access)),
            (404, Some(Reason::Unsupported)),
            (429, Some(Reason::Limit)),
            (503, Some(Reason::Temporary)),
        ] {
            assert_eq!(
                classify(&Ok(json_payload(status, json!({"secret":"never show"})))),
                reason
            );
        }
        assert_eq!(
            classify(&Err("client.imageGeneration.unavailable".into())),
            Some(Reason::Unavailable)
        );
    }

    #[test]
    fn failed_images_keep_their_own_reason_when_history_replays_out_of_order() {
        let errors = ImageErrors::default();
        let mut first =
            json!({"id":"one","type":"imageGeneration","status":"failed","failure":null});
        let mut other = first.clone();
        let mut success = json!({"id":"ok","type":"imageGeneration","status":"completed"});
        errors.push("a", Reason::Limit);
        errors.annotate("b", &mut other, true);
        errors.annotate("a", &mut success, true);
        assert!(success.get("imageFailure").is_none() && other.get("imageFailure").is_none());
        errors.annotate("a", &mut first, true);
        errors.push("a", Reason::Auth);
        let mut second = json!({"id":"two","type":"imageGeneration","status":"failed"});
        errors.annotate("a", &mut first, true);
        errors.annotate("a", &mut second, true);
        let mut turn = json!({"id":"a","items":[second,other]});
        errors.annotate_turn(&mut turn);
        assert_eq!(turn["items"][0]["imageFailure"], "auth");
        assert_eq!(turn["items"][1]["imageFailure"], "limit");
    }
}

//! Keep the read-only tool and the status-changing tool disjoint, including malformed requests.
use super::{protocol, Outcome, MAX_QUERIES, MAX_UPDATES};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashSet;
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Arguments {
    pub thread_id: String,
    pub reference_id: Uuid,
    message_ids: Option<Vec<Uuid>>,
    offset: Option<usize>,
    handled: Option<bool>,
}

fn valid_ids(ids: &[Uuid], limit: usize) -> bool {
    (1..=limit).contains(&ids.len())
        && !ids.iter().any(Uuid::is_nil)
        && ids.iter().collect::<HashSet<_>>().len() == ids.len()
}

impl Arguments {
    pub fn parse(params: &mut Value) -> Option<Self> {
        let input = params["arguments"].take();
        // An explicit null must never expand a malformed subset into the whole selection.
        if input.as_object()?.values().any(Value::is_null) {
            return None;
        }
        let args: Self = serde_json::from_value(input).ok()?;
        if protocol::id(&args.thread_id).is_err() || args.reference_id.is_nil() {
            return None;
        }
        let valid = match (params["name"].as_str()?, args.handled, &args.message_ids) {
            ("gui_webhook_get_status", None, None) => {
                args.offset.unwrap_or(0).checked_add(MAX_QUERIES).is_some()
            }
            ("gui_webhook_get_status", None, Some(ids)) => {
                args.offset.is_none() && valid_ids(ids, MAX_QUERIES)
            }
            ("gui_webhook_set_status", Some(_), Some(ids)) => {
                args.offset.is_none() && valid_ids(ids, MAX_UPDATES)
            }
            _ => false,
        };
        valid.then_some(args)
    }

    pub fn writes(&self) -> bool {
        self.handled.is_some()
    }

    pub fn command(&self, selection: &str) -> Value {
        let mut command = json!({"module":"webhooks", "id":selection, "action":"getStatus"});
        if let Some(ids) = &self.message_ids {
            command["messageIds"] = json!(ids);
        }
        if let Some(offset) = self.offset {
            command["offset"] = json!(offset);
        }
        if let Some(handled) = self.handled {
            command["action"] = json!("setStatus");
            command["handled"] = json!(handled);
        }
        command
    }

    pub fn receipt(&self, reply: Option<Outcome>) -> Value {
        match reply {
            Some(Outcome::Updated { message_ids })
                if self.writes()
                    && self
                        .message_ids
                        .as_ref()
                        .is_some_and(|ids| ids.starts_with(&message_ids)) =>
            {
                if Some(&message_ids) == self.message_ids.as_ref() {
                    json!({"status":"updated","messageIds":message_ids,"handled":self.handled})
                } else {
                    json!({"error":"updateUnconfirmed","messageIds":message_ids,"handled":self.handled})
                }
            }
            Some(Outcome::Statuses {
                messages,
                next_offset,
            }) if !self.writes() => {
                let ids: Vec<_> = messages.iter().map(|message| message.id).collect();
                let valid_page = match &self.message_ids {
                    Some(expected) => next_offset.is_none() && expected == &ids,
                    None => next_offset.is_none_or(|next| {
                        ids.len() == MAX_QUERIES && next == self.offset.unwrap_or(0) + MAX_QUERIES
                    }),
                };
                if !valid_page || !valid_ids(&ids, MAX_QUERIES) {
                    return json!({"error":"referenceUnavailable"});
                }
                let mut result = json!({"status":"statuses", "messages":messages});
                if let Some(next) = next_offset {
                    result["nextOffset"] = json!(next);
                }
                result
            }
            Some(Outcome::Invalid) => json!({"error":"invalidRequest"}),
            Some(Outcome::ReadOnly) => json!({"error":"readOnly"}),
            Some(Outcome::Unavailable) => json!({"error":"referenceUnavailable"}),
            _ if self.writes() => json!({"error":"updateUnconfirmed"}),
            _ => json!({"error":"referenceUnavailable"}),
        }
    }
}

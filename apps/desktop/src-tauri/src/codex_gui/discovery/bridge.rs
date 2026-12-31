//! Send an opaque challenge over the normal GUI event stream. Only the client that selected
//! the document can claim the actual request, which is never broadcast to the other devices.
use super::{editor::WorkingCopy, lounge, Grant};
use crate::codex_gui::{
    error::{GuiError, Result},
    protocol::{GuiEvent, GuiResponse},
};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, VecDeque},
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::sync::{oneshot, Mutex};
use uuid::Uuid;

const MAX_REFERENCES: usize = 256;
const LIFETIME: Duration = Duration::from_secs(8 * 60 * 60);
const CLAIM_WAIT: Duration = Duration::from_secs(8);
const REPLY_WAIT: Duration = Duration::from_secs(90);

#[derive(Debug, Deserialize)]
#[serde(tag = "status", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Outcome {
    Context {
        message: Box<lounge::Message>,
        before: Vec<lounge::Message>,
        after: Vec<lounge::Message>,
    },
    Sent,
    Queued,
    Muted,
    AwaitingReply,
    ReadOnly,
    Statuses {
        messages: Vec<super::webhooks::MessageStatus>,
        #[serde(rename = "nextOffset")]
        next_offset: Option<usize>,
    },
    Updated {
        #[serde(rename = "messageIds")]
        message_ids: Vec<Uuid>,
    },
    Unconfirmed,
    Read {
        data: String,
    },
    Saved,
    Changed,
    Invalid,
    Unavailable,
    TooLarge,
}

#[derive(Debug, Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum Reply {
    Claim {
        request_id: Uuid,
        binding: Uuid,
    },
    Finish {
        request_id: Uuid,
        binding: Uuid,
        result: Outcome,
    },
}

pub(super) struct Entry {
    pub grant: Grant,
    pub working: Mutex<Option<WorkingCopy>>,
    pub sends: Mutex<lounge::Receipts>,
    pub updating: Mutex<()>,
    created: Instant,
}

struct Pending {
    binding: Uuid,
    command: Option<(Value, oneshot::Sender<()>)>,
    done: oneshot::Sender<Outcome>,
}

#[derive(Default)]
pub(crate) struct Documents {
    entries: Mutex<VecDeque<Arc<Entry>>>,
    requests: Mutex<HashMap<Uuid, Pending>>,
    writable_turns: Mutex<VecDeque<(String, String)>>,
}

impl Documents {
    pub(super) async fn can_write(&self, thread: &str, turn: Option<&str>) -> bool {
        self.writable_turns
            .lock()
            .await
            .iter()
            .any(|(id, current)| id == thread && turn.is_none_or(|target| current == target))
    }

    pub(in crate::codex_gui) async fn accepted(
        &self,
        access: super::TurnAccess,
        data: &Value,
        grants: Vec<Grant>,
    ) {
        if let Some(thread) = access.start {
            let mut turns = self.writable_turns.lock().await;
            turns.retain(|(id, _)| id != &thread);
            if let Some(id) = data["turn"]["id"].as_str().filter(|_| access.writable) {
                turns.push_back((thread, id.to_owned()));
                if turns.len() > MAX_REFERENCES {
                    turns.pop_front();
                }
            }
        }
        if grants.is_empty() {
            return;
        }
        let mut entries = self.entries.lock().await;
        entries.retain(|entry| entry.created.elapsed() < LIFETIME);
        for grant in grants {
            // Re-submitting a selection as read-only must retire its previous write capability.
            if matches!(
                grant.module,
                super::Module::Lounge | super::Module::Webhooks
            ) {
                entries.retain(|entry| {
                    entry.grant.module != grant.module
                        || entry.grant.thread != grant.thread
                        || entry.grant.id != grant.id
                });
            }
            if entries.len() >= MAX_REFERENCES {
                entries.pop_front();
            }
            entries.push_back(Arc::new(Entry {
                grant,
                working: Mutex::new(None),
                sends: Mutex::default(),
                updating: Mutex::default(),
                created: Instant::now(),
            }));
        }
    }

    pub(super) async fn lookup(&self, reference: Uuid, thread: &str) -> Option<Arc<Entry>> {
        let mut entries = self.entries.lock().await;
        entries.retain(|entry| entry.created.elapsed() < LIFETIME);
        entries
            .iter()
            .find(|entry| entry.grant.reference == reference && entry.grant.thread == thread)
            .cloned()
    }

    pub(in crate::codex_gui) async fn clear(&self) {
        self.writable_turns.lock().await.clear();
        self.entries.lock().await.clear();
        self.requests.lock().await.clear();
    }

    pub(super) async fn exchange(
        &self,
        grant: &Grant,
        command: Value,
        publish: impl FnOnce(GuiEvent),
    ) -> Option<Outcome> {
        self.exchange_with_claim(grant, command, |event, claimed| async move {
            publish(event);
            claimed.await.is_ok()
        })
        .await
    }

    /// Only the opaque challenge can be announced while waiting. Claim consumes the command once.
    pub(super) async fn exchange_with_claim<F: std::future::Future<Output = bool>>(
        &self,
        grant: &Grant,
        command: Value,
        announce: impl FnOnce(GuiEvent, oneshot::Receiver<()>) -> F,
    ) -> Option<Outcome> {
        let request = Uuid::new_v4();
        let challenge = Sha256::digest(format!("{request}:{}", grant.binding));
        let (done, result) = oneshot::channel();
        let (claim, claimed) = oneshot::channel();
        self.requests.lock().await.insert(
            request,
            Pending {
                binding: grant.binding,
                command: Some((command, claim)),
                done,
            },
        );
        let event = GuiEvent {
            method: "discovery/document".into(),
            params: json!({"requestId":request,"challenge":format!("{challenge:x}")}),
            id: None,
        };
        let ready = tokio::time::timeout(CLAIM_WAIT, announce(event, claimed)).await;
        let response = if matches!(ready, Ok(true)) {
            tokio::time::timeout(REPLY_WAIT, result)
                .await
                .ok()
                .and_then(|response| response.ok())
        } else {
            Some(Outcome::Unavailable)
        };
        self.requests.lock().await.remove(&request);
        response
    }

    pub(in crate::codex_gui) async fn reply(&self, reply: Reply) -> Result<GuiResponse> {
        let mut requests = self.requests.lock().await;
        let (id, binding) = match &reply {
            Reply::Claim {
                request_id,
                binding,
            }
            | Reply::Finish {
                request_id,
                binding,
                ..
            } => (*request_id, *binding),
        };
        let pending = requests
            .get_mut(&id)
            .filter(|item| item.binding == binding)
            .ok_or(GuiError::InvalidRequest)?;
        let data = match reply {
            Reply::Claim { .. } => {
                let (command, sender) = pending.command.take().ok_or(GuiError::InvalidRequest)?;
                sender.send(()).map_err(|_| GuiError::InvalidRequest)?;
                command
            }
            Reply::Finish { result, .. } => {
                if pending.command.is_some() {
                    return Err(GuiError::InvalidRequest);
                }
                let item = requests.remove(&id).ok_or(GuiError::InvalidRequest)?;
                item.done
                    .send(result)
                    .map_err(|_| GuiError::InvalidRequest)?;
                json!({"ok":true})
            }
        };
        Ok(GuiResponse { data })
    }
}

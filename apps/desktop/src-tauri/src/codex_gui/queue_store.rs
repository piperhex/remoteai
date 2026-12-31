//! Durable GUI outbox. SQLite serializes complete snapshots and rejects stale writers.
use super::prompt::AttachmentKind;
use rusqlite::{Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, path::Path, time::Duration};
use tauri::{AppHandle, Manager};

const MAX_SNAPSHOT_BYTES: usize = 256 * 1024 * 1024;
const MAX_THREADS: usize = 1000;
const MAX_MESSAGES: usize = 100;
const BUSY_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, thiserror::Error)]
pub(super) enum QueueError {
    #[error("待发送消息未能保存，请检查可用空间后重试。")]
    Storage,
    #[error("待发送消息已在另一窗口更新，请重新打开聊天。")]
    Conflict,
    #[error("待发送消息过多或内容无效，请减少附件后重试。")]
    Invalid,
}
type Result<T> = std::result::Result<T, QueueError>;

#[derive(Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct QueueSnapshot {
    revision: u64,
    threads: BTreeMap<String, Vec<QueueMessage>>,
}

impl QueueSnapshot {
    fn has_pending(&self, thread_ids: &[String]) -> bool {
        thread_ids.iter().any(|id| {
            self.threads
                .get(id)
                .is_some_and(|messages| !messages.is_empty())
        })
    }
}

/// Check the durable GUI outbox as well as the engine queue before deleting a tree.
pub(super) async fn has_pending(app: AppHandle, thread_ids: &[String]) -> Result<bool> {
    Ok(access(app, None).await?.has_pending(thread_ids))
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct QueueMessage {
    id: String,
    /// Preserve the originating client's receipt when the durable queue is restored.
    #[serde(skip_serializing_if = "Option::is_none")]
    client_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    continue_turn_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    plan_mode: Option<bool>,
    text: String,
    images: Vec<String>,
    skills: Vec<Skill>,
    #[serde(skip_serializing_if = "Option::is_none")]
    attachments: Option<Vec<Attachment>>,
    model: String,
    effort: String,
    access: AccessMode,
    #[serde(skip_serializing_if = "Option::is_none")]
    busy: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    needs_review: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    transfer_mode: Option<TransferMode>,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
enum AccessMode {
    ReadOnly,
    WorkspaceWrite,
    DangerFullAccess,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum TransferMode {
    Direct,
    Relay,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Skill {
    name: String,
    path: String,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Attachment {
    kind: AttachmentKind,
    name: String,
    path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    data: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    discovery: Option<super::discovery::Reference>,
}

fn identifier(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 200
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"-_".contains(&byte))
}

fn encode(snapshot: &QueueSnapshot) -> Result<String> {
    if snapshot.threads.len() > MAX_THREADS
        || snapshot.threads.iter().any(|(id, messages)| {
            !identifier(id)
                || messages.len() > MAX_MESSAGES
                || messages.iter().any(|message| {
                    !identifier(&message.id)
                        || message
                            .continue_turn_id
                            .as_deref()
                            .is_some_and(|id| super::protocol::id(id).is_err())
                        || message.images.len() > 12
                        || message.skills.len() > 100
                        || message
                            .attachments
                            .as_ref()
                            .is_some_and(|files| files.len() > 32)
                })
        })
    {
        return Err(QueueError::Invalid);
    }
    let json = serde_json::to_string(snapshot).map_err(|_| QueueError::Invalid)?;
    if json.len() > MAX_SNAPSHOT_BYTES {
        return Err(QueueError::Invalid);
    }
    Ok(json)
}

fn connect(root: &Path) -> Result<Connection> {
    std::fs::create_dir_all(root).map_err(|_| QueueError::Storage)?;
    let connection =
        Connection::open(root.join("codex-gui-outbox.db")).map_err(|_| QueueError::Storage)?;
    connection
        .busy_timeout(BUSY_TIMEOUT)
        .map_err(|_| QueueError::Storage)?;
    connection.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS outbox (id INTEGER PRIMARY KEY CHECK(id=1), payload TEXT NOT NULL);")
        .map_err(|_| QueueError::Storage)?;
    Ok(connection)
}

fn read(connection: &Connection) -> Result<QueueSnapshot> {
    let value: Option<String> = connection
        .query_row("SELECT payload FROM outbox WHERE id=1", [], |row| {
            row.get(0)
        })
        .optional()
        .map_err(|_| QueueError::Storage)?;
    let Some(value) = value else {
        return Ok(QueueSnapshot::default());
    };
    if value.len() > MAX_SNAPSHOT_BYTES {
        return Err(QueueError::Invalid);
    }
    serde_json::from_str(&value).map_err(|_| QueueError::Storage)
}

fn save(connection: &mut Connection, mut snapshot: QueueSnapshot) -> Result<QueueSnapshot> {
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| QueueError::Storage)?;
    if read(&transaction)?.revision != snapshot.revision {
        return Err(QueueError::Conflict);
    }
    // Older clients keep an empty list after the last message leaves a conversation.
    snapshot.threads.retain(|_, messages| !messages.is_empty());
    snapshot.revision = snapshot
        .revision
        .checked_add(1)
        .ok_or(QueueError::Invalid)?;
    let json = encode(&snapshot)?;
    transaction
        .execute(
            "INSERT INTO outbox(id,payload) VALUES(1,?1)
        ON CONFLICT(id) DO UPDATE SET payload=excluded.payload",
            [json],
        )
        .map_err(|_| QueueError::Storage)?;
    transaction.commit().map_err(|_| QueueError::Storage)?;
    Ok(snapshot)
}

/// A readable outbox must stay available even when legacy cleanup cannot write.
fn restore(mut connection: Connection) -> Result<(QueueSnapshot, bool)> {
    let snapshot = read(&connection)?;
    if !snapshot.threads.values().any(Vec::is_empty) {
        return Ok((snapshot, false));
    }
    // Each operation owns its connection. Never wait behind a writer for optional cleanup.
    if connection.busy_timeout(Duration::ZERO).is_err() {
        return Ok((snapshot, false));
    }
    match save(&mut connection, snapshot) {
        Ok(saved) => Ok((saved, true)),
        // Another writer may have advanced the revision. Propagate genuine read failures.
        Err(_) => Ok((read(&connection)?, false)),
    }
}

fn access_store(
    mut connection: Connection,
    snapshot: Option<QueueSnapshot>,
    publish: impl FnOnce(u64),
) -> Result<QueueSnapshot> {
    let (current, changed) = match snapshot {
        Some(snapshot) => (save(&mut connection, snapshot)?, true),
        None => restore(connection)?,
    };
    if changed {
        publish(current.revision);
    }
    Ok(current)
}

async fn access(app: AppHandle, snapshot: Option<QueueSnapshot>) -> Result<QueueSnapshot> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = app.path().app_data_dir().map_err(|_| QueueError::Storage)?;
        access_store(connect(&root)?, snapshot, |revision| {
            super::web::publish(&app, "codex-gui-queue-changed", revision);
        })
    })
    .await
    .map_err(|_| QueueError::Storage)?
}

#[tauri::command]
pub(crate) async fn codex_gui_queue_read(
    app: AppHandle,
) -> std::result::Result<QueueSnapshot, String> {
    access(app, None).await.map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) async fn codex_gui_queue_save(
    app: AppHandle,
    snapshot: QueueSnapshot,
) -> std::result::Result<QueueSnapshot, String> {
    access(app, Some(snapshot))
        .await
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    mod recovery;

    fn draft() -> serde_json::Value {
        json!({
            "id":"message","clientId":"phone-receipt","text":"follow up","images":[],"skills":[],
            "model":"model","effort":"high","access":"read-only","needsReview":true,
            "attachments":[{"kind":"file","name":"note.txt","path":"","data":"YQ=="}]
        })
    }

    #[test]
    fn compacts_legacy_queues_once_and_preserves_pending_messages_and_revision_checks() {
        let root = tempfile::tempdir().unwrap();
        let mut connection = connect(root.path()).unwrap();
        let mut legacy = json!({"revision":42,"threads":{"pending":[draft()]}});
        for i in 1..MAX_THREADS {
            legacy["threads"][format!("old-{i}")] = json!([]);
        }
        connection
            .execute("INSERT INTO outbox VALUES (1, ?1)", [legacy.to_string()])
            .unwrap();

        let (restored, changed) = restore(connect(root.path()).unwrap()).unwrap();
        assert!(changed);
        let expected = json!({"revision":43,"threads":{"pending":[draft()]}});
        assert_eq!(serde_json::to_value(restored).unwrap(), expected);
        let stale = serde_json::from_value(legacy).unwrap();
        assert!(matches!(
            save(&mut connection, stale),
            Err(QueueError::Conflict)
        ));
        drop(connection);

        let (restored, changed) = restore(connect(root.path()).unwrap()).unwrap();
        assert!(!changed);
        assert_eq!(serde_json::to_value(restored).unwrap(), expected);
    }

    #[test]
    fn accepts_a_new_draft_after_a_thousand_empty_queues_but_still_limits_pending_threads() {
        let root = tempfile::tempdir().unwrap();
        let mut connection = connect(root.path()).unwrap();
        let mut input = json!({"revision":0,"threads":{"new":[draft()]}});
        for i in 0..MAX_THREADS {
            input["threads"][format!("old-{i}")] = json!([]);
        }
        let saved = save(&mut connection, serde_json::from_value(input).unwrap()).unwrap();
        let mut expected = json!({"revision":1,"threads":{"new":[draft()]}});
        assert_eq!(serde_json::to_value(saved).unwrap(), expected);
        assert_eq!(
            serde_json::to_value(read(&connection).unwrap()).unwrap(),
            expected
        );

        for i in 1..MAX_THREADS {
            expected["threads"][format!("active-{i}")] = json!([draft()]);
        }
        let mut full = save(&mut connection, serde_json::from_value(expected).unwrap()).unwrap();
        assert_eq!(full.threads.len(), MAX_THREADS);
        full.threads.insert(
            "extra".into(),
            serde_json::from_value(json!([draft()])).unwrap(),
        );
        assert!(matches!(
            save(&mut connection, full),
            Err(QueueError::Invalid)
        ));
        let retained = read(&connection).unwrap();
        assert_eq!(retained.revision, 2);
        assert_eq!(retained.threads.len(), MAX_THREADS);
        assert!(!retained.threads.contains_key("extra"));
    }

    #[test]
    fn restores_an_attachment_only_computer_message_for_dispatch() {
        use crate::codex_gui::protocol::GuiRequest;

        let attachment = json!({
            "kind": "computer", "name": "Office PC", "path": "remote-computer://office-pc"
        });
        let message = json!({
            "id": "message", "clientId": "web-request", "text": "", "images": [], "skills": [],
            "attachments": [attachment], "model": "model", "effort": "high", "access": "read-only"
        });
        let snapshot = json!({"revision": 0, "threads": {"thread": [message]}});
        let root = tempfile::tempdir().unwrap();
        let mut connection = connect(root.path()).unwrap();
        save(&mut connection, serde_json::from_value(snapshot).unwrap()).unwrap();
        drop(connection);

        let restored = read(&connect(root.path()).unwrap()).unwrap();
        let messages = serde_json::to_value(&restored.threads["thread"]).unwrap();
        assert_eq!(messages, json!([message]));
        let batch = json!({"operation": "sendBatch", "threadId": "thread", "messages": messages});
        let (method, params) = serde_json::from_value::<GuiRequest>(batch)
            .unwrap()
            .into_rpc()
            .unwrap();
        assert_eq!(method, "turn/start");
        let mut display = json!({"type": "userMessage", "content": params["input"]});
        crate::codex_gui::conversation_context::display(&mut display);
        assert_eq!(
            display["content"][1],
            json!({
                "type": "mention", "name": attachment["name"], "path": attachment["path"]
            })
        );
    }

    #[test]
    fn preserves_remote_client_receipts_and_continuation_targets_after_reopening() {
        for transfer_mode in ["direct", "relay"] {
            let root = tempfile::tempdir().unwrap();
            let mut payload = serde_json::json!({"revision":0,"threads":{
                "thread":[{"id":"message","clientId":"local-phone-request","text":"continue",
                    "continueTurnId":"interrupted-turn",
                    "images":[],"skills":[],"model":"model","effort":"high",
                    "access":"read-only","transferMode":transfer_mode},
                    {"id":"ordinary","text":"hello","images":[],"skills":[],
                    "model":"model","effort":"high","access":"read-only"}]
            }});
            let snapshot: QueueSnapshot = serde_json::from_value(payload.clone()).unwrap();
            let mut connection = connect(root.path()).unwrap();
            let saved = save(&mut connection, snapshot).unwrap();
            payload["revision"] = serde_json::json!(1);
            assert_eq!(serde_json::to_value(saved).unwrap(), payload);
            drop(connection);

            let connection = connect(root.path()).unwrap();
            let restored = read(&connection).unwrap();
            assert_eq!(serde_json::to_value(restored).unwrap(), payload);
        }
    }

    #[test]
    fn rejects_an_invalid_continuation_target_without_replacing_the_queue() {
        let root = tempfile::tempdir().unwrap();
        let mut connection = connect(root.path()).unwrap();
        let mut payload = serde_json::json!({"revision":0,"threads":{
            "thread":[{"id":"message","text":"continue","images":[],"skills":[],
                "model":"model","effort":"high","access":"read-only","continueTurnId":"turn-1"}]
        }});
        let saved = save(
            &mut connection,
            serde_json::from_value(payload.clone()).unwrap(),
        )
        .unwrap();
        payload["revision"] = saved.revision.into();
        payload["threads"]["thread"][0]["continueTurnId"] = "invalid/turn".into();
        let invalid = serde_json::from_value(payload).unwrap();
        assert!(matches!(
            save(&mut connection, invalid),
            Err(QueueError::Invalid)
        ));
        assert_eq!(
            serde_json::to_value(read(&connection).unwrap()).unwrap(),
            serde_json::to_value(saved).unwrap()
        );
    }

    #[test]
    fn persists_across_connections_and_rejects_stale_snapshots() {
        let root = std::env::temp_dir().join(format!("csw-outbox-{}", uuid::Uuid::new_v4()));
        let mut connection = connect(&root).unwrap();
        let snapshot: QueueSnapshot =
            serde_json::from_value(serde_json::json!({"revision":0,"threads":{
                "thread":[{"id":"message","text":"hello","images":[],"skills":[],
                    "attachments":[{"kind":"coze","name":"库存",
                        "path":"coze://f321c884-a198-4244-ad4f-53762b3d2aba"},
                        {"kind":"ssh","name":"开发服务器","path":"ssh-profile://development"}],
                    "model":"model","effort":"high","access":"read-only","busy":true}]
            }}))
            .unwrap();
        save(&mut connection, snapshot).unwrap();
        assert!(matches!(
            save(&mut connection, QueueSnapshot::default()),
            Err(QueueError::Conflict)
        ));
        drop(connection);
        let connection = connect(&root).unwrap();
        let restored = read(&connection).unwrap();
        assert_eq!(restored.revision, 1);
        assert_eq!(restored.threads["thread"][0].busy, Some(true));
        let saved = serde_json::to_value(&restored).unwrap();
        assert_eq!(
            saved["threads"]["thread"][0]["attachments"][0]["kind"],
            "coze"
        );
        assert_eq!(
            saved["threads"]["thread"][0]["attachments"][1],
            serde_json::json!({
            "kind":"ssh", "name":"开发服务器", "path":"ssh-profile://development"})
        );
        assert!(restored.has_pending(&["parent".into(), "thread".into()]));
        assert!(!restored.has_pending(&["unrelated".into()]));
        assert!(!QueueSnapshot::default().has_pending(&["thread".into()]));
        drop(connection);
        std::fs::remove_dir_all(root).unwrap();
    }
}

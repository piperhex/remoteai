use super::*;
use crate::codex_gui::{
    attachment_uploads, conversation_context,
    discovery::{self, Reply},
    protocol::GuiRequest,
    upload_policy::UploadLimits,
};
use sha2::{Digest, Sha256};

struct Fixture {
    docs: Documents,
    binding: Uuid,
    reference: Uuid,
    context: Value,
}

fn attachment(allow_send: bool) -> Value {
    json!({"kind":"file", "name":"[Chat] release.json", "data":"e30=", "path":"",
        "discovery":{"module":"lounge","id":"a".repeat(64),"binding":Uuid::new_v4(),"allowSend":allow_send}})
}

fn request(item: Value, access: &str) -> GuiRequest {
    serde_json::from_value(json!({"operation":"send","threadId":"chat","text":"review",
        "images":[], "attachments":[item], "access":access}))
    .unwrap()
}

impl Fixture {
    async fn new(allow_send: bool, access: &str) -> Self {
        let temp = tempfile::tempdir().unwrap();
        let docs = Documents::default();
        let mut input = request(attachment(allow_send), access);
        let policy = docs.access(&input).await;
        attachment_uploads::prepare_request(
            &mut input,
            &temp.path().canonicalize().unwrap(),
            UploadLimits::default(),
        )
        .unwrap();
        let grants = discovery::prepare(&mut input, policy.writable);
        assert_eq!(grants.len(), 1);
        let binding = grants[0].binding;
        let reference = grants[0].reference;
        let (_, params) = input.into_rpc().unwrap();
        assert!(!params.to_string().contains(&binding.to_string()));
        let text = params["input"][2]["text"].as_str().unwrap();
        let context: Value = serde_json::from_str(text.lines().nth(1).unwrap()).unwrap();
        assert_eq!(context["kind"], "lounge");
        assert_eq!(context["readTool"], "codex_gui.gui_lounge_read");
        assert_eq!(context["referenceId"], reference.to_string());
        let mut history = json!({"type":"userMessage","content":params["input"]});
        conversation_context::display(&mut history);
        assert!(!history.to_string().contains(&reference.to_string()));
        docs.accepted(policy, &json!({"turn":{"id":"active"}}), grants)
            .await;
        Self {
            docs,
            binding,
            reference,
            context,
        }
    }

    fn read(&self) -> Value {
        json!({"name":"gui_lounge_read", "arguments":{"threadId":"chat","referenceId":self.reference},
            "_meta":{"x-codex-turn-metadata":{"thread_id":"chat","turn_id":"active"}}})
    }

    fn send(&self) -> Value {
        let mut input = self.read();
        input["name"] = json!("gui_lounge_send");
        input["arguments"]["requestId"] = json!("message-1");
        input["arguments"]["text"] = json!("Ready");
        input
    }

    async fn local(&self, input: Value) -> Value {
        self.docs
            .lounge(input, Some("active"), |_| {
                panic!("operation must not be dispatched")
            })
            .await
    }

    async fn run(&self, input: Value, result: Value) -> (Value, Value) {
        let (publish, event) = tokio::sync::oneshot::channel();
        let request = self.docs.lounge(input, Some("active"), |value| {
            assert!(publish.send(value).is_ok())
        });
        let respond = async {
            let event = event.await.unwrap();
            let id = event.params["requestId"].as_str().unwrap();
            let challenge = Sha256::digest(format!("{id}:{}", self.binding));
            assert_eq!(
                event.params,
                json!({"requestId":id,"challenge":format!("{challenge:x}")})
            );
            let request_id = Uuid::parse_str(id).unwrap();
            let binding = self.binding;
            let command = self
                .docs
                .reply(Reply::Claim {
                    request_id,
                    binding,
                })
                .await
                .unwrap()
                .data;
            let result = serde_json::from_value(result).unwrap();
            self.docs
                .reply(Reply::Finish {
                    request_id,
                    binding,
                    result,
                })
                .await
                .unwrap();
            command
        };
        tokio::join!(request, respond)
    }
}

fn message() -> Value {
    json!({"sender":"Lin","mine":false,"sentAt":"2026-11-10T10:30:00Z","text":"release","imageCount":0,"files":[]})
}

#[tokio::test]
async fn read_returns_only_requested_neighbors_and_never_grants_send_by_default() {
    for (allow, access) in [(false, "workspace-write"), (true, "read-only")] {
        let f = Fixture::new(allow, access).await;
        assert_eq!(f.context["canSend"], false);
        assert!(f.context.get("sendTool").is_none());
        assert_eq!(f.local(f.send()).await["error"], "readOnly");
        let reply =
            json!({"status":"context", "message":message(), "before":[message()], "after":[]});
        let (result, command) = f.run(f.read(), reply.clone()).await;
        assert_eq!(
            command,
            json!({"action":"read","module":"lounge","id":"a".repeat(64),"before":3,"after":3})
        );
        assert_eq!(result["message"], message());
        assert_eq!(result["before"], json!([message()]));
        assert_eq!(result["canSend"], false);
        let mut original = f.read();
        original["arguments"]["before"] = json!(0);
        assert_eq!(f.run(original, reply).await.0["error"], "invalidResponse");
    }
}

#[tokio::test]
async fn send_is_idempotent_even_after_an_uncertain_reply() {
    for status in ["sent", "queued", "unconfirmed"] {
        let f = Fixture::new(true, "workspace-write").await;
        assert_eq!(f.context["sendTool"], "codex_gui.gui_lounge_send");
        let mut send = f.send();
        let (receipt, command) = f.run(send.clone(), json!({"status":status})).await;
        assert_eq!(
            command,
            json!({"action":"send","module":"lounge","id":"a".repeat(64),
            "text":"Ready","replyToReference":false})
        );
        if status == "unconfirmed" {
            assert_eq!(receipt["error"], "sendUnconfirmed");
        } else {
            assert_eq!(receipt, json!({"status":status,"requestId":"message-1"}));
        }
        assert_eq!(receipt, f.local(send.clone()).await);
        send["arguments"]["replyToReference"] = json!(true);
        assert_eq!(f.local(send.clone()).await["error"], "requestConflict");
        send["arguments"]["requestId"] = json!("reply-2");
        let (receipt, command) = f.run(send, json!({"status":"muted"})).await;
        assert_eq!(command["replyToReference"], true);
        assert_eq!(receipt["error"], "muted");
    }
}

#[tokio::test]
async fn only_the_current_writable_turn_can_send_even_without_caller_metadata() {
    let f = Fixture::new(true, "workspace-write").await;
    let mut send = f.send();
    send["_meta"]["x-codex-turn-metadata"]["turn_id"] = json!(42);
    assert_eq!(f.local(send.clone()).await["error"], "readOnly");
    send.as_object_mut().unwrap().remove("_meta");
    for active in [None, Some("another")] {
        let result = f
            .docs
            .lounge(send.clone(), active, |_| panic!("stale turn"))
            .await;
        assert_eq!(result["error"], "readOnly");
    }
    assert_eq!(
        f.run(send, json!({"status":"sent"})).await.0["status"],
        "sent"
    );
}

#[tokio::test]
async fn resubmitting_the_same_message_supersedes_its_old_send_permission_in_this_thread() {
    let f = Fixture::new(true, "workspace-write").await;
    let old = f.docs.lookup(f.reference, "chat").await.unwrap();
    let replacement = Uuid::new_v4();
    let grant = |thread: &str, reference| super::super::Grant {
        module: Module::Lounge,
        thread: thread.to_owned(),
        id: old.grant.id.clone(),
        binding: Uuid::new_v4(),
        reference,
        direct: false,
        writable: false,
    };
    let other = Uuid::new_v4();
    f.docs
        .accepted(
            Default::default(),
            &Value::Null,
            vec![grant("other", other)],
        )
        .await;
    assert!(f.docs.lookup(f.reference, "chat").await.is_some());
    f.docs
        .accepted(
            Default::default(),
            &Value::Null,
            vec![grant("chat", replacement)],
        )
        .await;
    assert_eq!(f.local(f.send()).await["error"], "referenceUnavailable");
    assert!(f.docs.lookup(other, "other").await.is_some());
    let mut send = f.send();
    send["arguments"]["referenceId"] = json!(replacement);
    assert_eq!(f.local(send).await["error"], "readOnly");
}

#[tokio::test]
async fn rejects_redirection_excessive_context_wrong_caller_and_expired_access() {
    let f = Fixture::new(true, "danger-full-access").await;
    for (mut input, key, value) in [
        (f.read(), "after", json!(11)),
        (f.read(), "before", json!(-1)),
        (f.read(), "conversation", json!("another")),
        (f.send(), "to", json!("someone")),
        (f.send(), "text", json!(" ")),
        (f.send(), "text", json!("a".repeat(4001))),
        (f.send(), "requestId", json!("../x")),
        (f.send(), "threadId", json!("another")),
        (f.send(), "referenceId", json!(Uuid::new_v4())),
    ] {
        input["arguments"][key] = value;
        assert!(f.local(input).await.get("error").is_some());
    }
    let mut spoof = f.read();
    spoof["_meta"]["x-codex-turn-metadata"]["thread_id"] = json!("other");
    assert_eq!(f.local(spoof).await["error"], "referenceUnavailable");
    let mut stale = f.send();
    stale["_meta"]["x-codex-turn-metadata"]["turn_id"] = json!("other");
    assert_eq!(f.local(stale).await["error"], "readOnly");
    let access = f.docs.access(&request(attachment(true), "read-only")).await;
    f.docs
        .accepted(access, &json!({"turn":{"id":"next"}}), vec![])
        .await;
    assert_eq!(f.local(f.send()).await["error"], "readOnly");
    f.docs.clear().await;
    assert_eq!(f.local(f.read()).await["error"], "referenceUnavailable");
}

#[test]
fn rejects_invalid_lounge_metadata_before_creating_a_file() {
    let temp = tempfile::tempdir().unwrap();
    for (key, value) in [
        ("id", json!("abc")),
        ("allowSend", Value::Null),
        ("binding", json!(Uuid::nil())),
    ] {
        let mut item = attachment(false);
        item["discovery"][key] = value;
        let mut input = request(item, "workspace-write");
        assert!(attachment_uploads::prepare_request(
            &mut input,
            temp.path(),
            UploadLimits::default()
        )
        .is_err());
    }
    assert!(!temp.path().join("attachments").exists());
}

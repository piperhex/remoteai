use super::*;
use crate::codex_gui::{
    discovery::{Reply, TurnAccess},
    protocol::GuiRequest,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use sha2::{Digest, Sha256};

struct Fixture {
    docs: Documents,
    root: tempfile::TempDir,
    binding: Uuid,
    reference: Uuid,
}

impl Fixture {
    async fn new(writable: bool) -> Self {
        Self::with_module(writable, Module::Notes).await
    }

    async fn with_module(writable: bool, module: Module) -> Self {
        let docs = Documents::default();
        let binding = Uuid::new_v4();
        let reference = Uuid::new_v4();
        let access = TurnAccess {
            writable,
            start: Some("chat".into()),
        };
        docs.accepted(
            access,
            &json!({"turn":{"id":"active"}}),
            vec![Grant {
                reference,
                thread: "chat".into(),
                module,
                id: Uuid::new_v4().to_string(),
                binding,
                direct: false,
                writable,
            }],
        )
        .await;
        Self {
            docs,
            root: tempfile::tempdir().unwrap(),
            binding,
            reference,
        }
    }

    fn call(&self, action: &str, revision: Option<Uuid>) -> Arguments {
        parse(&json!({"arguments":{"action":action, "threadId":"chat",
            "referenceId":self.reference, "revision":revision},
            "_meta":{"x-codex-turn-metadata":{"thread_id":"chat"}}}))
        .unwrap()
    }

    async fn run(&self, args: Arguments, outcome: Value) -> (Result<Value>, Value) {
        let (publish, event) = tokio::sync::oneshot::channel();
        let request = self
            .docs
            .run(args, self.root.path(), UploadLimits::default(), |payload| {
                assert!(publish.send(payload).is_ok());
            });
        let respond = async {
            let event = event.await.unwrap();
            assert_eq!(event.method, "discovery/document");
            let id = event.params["requestId"].as_str().unwrap();
            let challenge = Sha256::digest(format!("{id}:{}", self.binding));
            assert_eq!(
                event.params,
                json!({"requestId":id,"challenge":format!("{challenge:x}")})
            );
            let claim = |key| {
                reply(json!({"operation":"discoveryDocument","action":"claim",
                "requestId":id,"binding":key}))
            };
            assert!(self.docs.reply(claim(Uuid::new_v4())).await.is_err());
            let command = self.docs.reply(claim(self.binding)).await.unwrap().data;
            assert!(self.docs.reply(claim(self.binding)).await.is_err());
            let finish = || {
                reply(json!({"operation":"discoveryDocument","action":"finish",
                "requestId":id,"binding":self.binding,"result":outcome}))
            };
            self.docs.reply(finish()).await.unwrap();
            assert!(self.docs.reply(finish()).await.is_err());
            command
        };
        tokio::join!(request, respond)
    }

    async fn read(&self) -> Value {
        let action = self.call("read", None);
        let (reply, command) = self
            .run(
                action,
                json!({"status":"read","data":STANDARD.encode("稿")}),
            )
            .await;
        assert_eq!(command["action"], "read");
        assert_eq!(command["module"], "notes");
        let reply = reply.unwrap();
        assert_eq!(reply["documentId"], command["id"]);
        assert_eq!(reply["text"], "稿");
        reply
    }

    async fn rejected(&self, args: Arguments) -> Failure {
        self.docs
            .run(args, self.root.path(), UploadLimits::default(), |_| {
                panic!("an invalid operation reached a device")
            })
            .await
            .unwrap_err()
    }
}

fn reply(body: Value) -> Reply {
    let GuiRequest::DiscoveryDocument(reply) = serde_json::from_value(body).unwrap() else {
        panic!("wrong request");
    };
    reply
}

#[tokio::test]
async fn supplements_inherit_the_correct_turn_and_later_read_only_turns_disable_saves() {
    let f = Fixture::new(true).await;
    let read = f.read().await;
    let steer = |turn| {
        serde_json::from_value(json!({"operation":"steer","threadId":"chat",
        "turnId":turn,"text":"update","images":[]}))
        .unwrap()
    };
    assert!(f.docs.access(&steer("active")).await.writable);
    assert!(!f.docs.access(&steer("another")).await.writable);
    for access in [json!("read-only"), Value::Null] {
        let next =
            serde_json::from_value(json!({"operation":"send","threadId":"chat","text":"read",
            "images":[], "access":access}))
            .unwrap();
        let policy = f.docs.access(&next).await;
        assert!(!policy.writable);
        f.docs
            .accepted(policy, &json!({"turn":{"id":"next"}}), vec![])
            .await;
        let save = f.call(
            "save",
            serde_json::from_value(read["revision"].clone()).unwrap(),
        );
        assert!(matches!(f.rejected(save).await, Failure::ReadOnly));
        assert_eq!(f.read().await["canSave"], false);
    }
}

#[tokio::test]
async fn original_can_be_read_and_saved_once_through_the_gui_protocol() {
    let f = Fixture::new(true).await;
    let read = f.read().await;
    assert_eq!(read["canSave"], true);
    let path = Path::new(read["workingPath"].as_str().unwrap());
    assert_eq!(std::fs::read_to_string(path).unwrap(), "稿");
    std::fs::write(path, "新内容").unwrap();
    let revision = serde_json::from_value(read["revision"].clone()).unwrap();
    let save = || f.call("save", Some(revision));
    let (reply, change) = f.run(save(), json!({"status":"saved"})).await;
    assert_eq!(change["id"], read["documentId"]);
    assert_eq!(change["revision"], format!("{:x}", Sha256::digest("稿")));
    assert_eq!(change["data"], STANDARD.encode("新内容"));
    assert_eq!(reply.unwrap()["status"], "saved");
    assert!(!path.exists());
    assert!(matches!(f.rejected(save()).await, Failure::Changed));
}

#[tokio::test]
async fn presentation_saves_require_an_editable_binary_package() {
    let f = Fixture::with_module(true, Module::Presentations).await;
    let data = include_bytes!("../../../../e2e/fixtures/milestones.pptx");
    let read = || f.call("read", None);
    let (reply, command) = f
        .run(
            read(),
            json!({"status":"read","data":STANDARD.encode(data)}),
        )
        .await;
    let reply = reply.unwrap();
    assert_eq!(command["module"], "presentations");
    assert_eq!(reply["canSave"], true);
    assert!(reply.get("text").is_none());
    let path = Path::new(reply["workingPath"].as_str().unwrap());
    assert_eq!(path.extension().unwrap(), "pptx");
    let revision = serde_json::from_value(reply["revision"].clone()).unwrap();
    let save = || f.call("save", Some(revision));
    let mut inline = save();
    inline.text = Some("invalid".into());
    assert!(matches!(f.rejected(inline).await, Failure::Invalid));
    std::fs::write(path, b"PK\x03\x04bogus").unwrap();
    assert!(matches!(f.rejected(save()).await, Failure::Invalid));
    std::fs::write(path, data).unwrap();
    let (reply, change) = f.run(save(), json!({"status":"saved"})).await;
    assert_eq!(change["module"], "presentations");
    assert_eq!(change["data"], STANDARD.encode(data));
    assert_eq!(reply.unwrap()["status"], "saved");
    let (reply, _) = f.run(read(), json!({"status":"read","data":"e30="})).await;
    assert_eq!(reply.unwrap()["canSave"], false);
}

#[tokio::test]
async fn inline_changes_require_a_current_revision_and_explicit_confirmation() {
    let f = Fixture::new(true).await;
    let first = f.read().await;
    let second = f.read().await;
    let save = |read: &Value| {
        let mut args = f.call(
            "save",
            serde_json::from_value(read["revision"].clone()).unwrap(),
        );
        args.text = Some("revised".into());
        args
    };
    assert!(matches!(f.rejected(save(&first)).await, Failure::Changed));
    let (reply, change) = f.run(save(&second), json!({"status":"changed"})).await;
    assert_eq!(change["data"], STANDARD.encode("revised"));
    assert!(matches!(reply, Err(Failure::Changed)));
    assert!(matches!(f.rejected(save(&second)).await, Failure::Changed));
}

#[tokio::test]
async fn mismatched_threads_read_only_access_and_expired_sessions_cannot_save() {
    let f = Fixture::new(false).await;
    let mut wrong = f.call("read", None);
    wrong.thread_id = "another".into();
    assert!(matches!(f.rejected(wrong).await, Failure::Unavailable));
    let result = f.read().await;
    assert_eq!(result["canSave"], false);
    let revision = serde_json::from_value(result["revision"].clone()).unwrap();
    assert!(matches!(
        f.rejected(f.call("save", revision)).await,
        Failure::ReadOnly
    ));
    f.docs.clear().await;
    assert!(matches!(
        f.rejected(f.call("read", None)).await,
        Failure::Unavailable
    ));
}

#[test]
fn operations_cannot_choose_arbitrary_paths_or_impersonate_another_caller() {
    let args = json!({"action":"read", "threadId":"chat", "referenceId":Uuid::new_v4()});
    assert!(parse(
        &json!({"arguments":args, "_meta":{"x-codex-turn-metadata":{"thread_id":"other"}}})
    )
    .is_err());
    for (key, value) in [
        ("path", json!("somewhere")),
        ("text", json!("read with text")),
        ("action", json!("save")),
        ("referenceId", json!(Uuid::nil())),
    ] {
        let mut bad = args.clone();
        bad[key] = value;
        assert!(parse(&json!({"arguments":bad})).is_err());
    }
}

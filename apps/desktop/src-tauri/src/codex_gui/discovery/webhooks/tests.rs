use super::*;
use crate::codex_gui::{
    attachment_uploads,
    discovery::{self, Reply},
    protocol::GuiRequest,
    upload_policy::UploadLimits,
};

struct Fixture {
    docs: Documents,
    binding: Uuid,
    reference: Uuid,
    selection: String,
    context: Value,
}

impl Fixture {
    async fn new(access: &str) -> Self {
        let docs = Documents::default();
        let temp = tempfile::tempdir().unwrap();
        let selection = Uuid::new_v4().to_string();
        let binding = Uuid::new_v4();
        let item = json!({"kind":"file","name":"[Webhook] messages.json","data":"e30=","path":"",
            "discovery":{"module":"webhooks","id":selection,"binding":binding}});
        let mut request: GuiRequest = serde_json::from_value(json!({"operation":"send",
            "threadId":"chat","text":"review","access":access,"images":[],"attachments":[item]}))
        .unwrap();
        let policy = docs.access(&request).await;
        attachment_uploads::prepare_request(
            &mut request,
            &temp.path().canonicalize().unwrap(),
            UploadLimits::default(),
        )
        .unwrap();
        let grants = discovery::prepare(&mut request, policy.writable);
        let reference = grants[0].reference;
        let (_, params) = request.into_rpc().unwrap();
        assert!(!params.to_string().contains(&binding.to_string()));
        assert!(!params.to_string().contains(&selection));
        assert!(!params.to_string().contains("gui_discovery_document"));
        let text = params["input"][2]["text"].as_str().unwrap();
        let context: Value = serde_json::from_str(text.lines().nth(1).unwrap()).unwrap();
        assert_eq!(context["kind"], "webhooks");
        assert!(context["snapshotPath"].as_str().unwrap().ends_with(".json"));
        let mut history = json!({"type":"userMessage","content":params["input"]});
        conversation_context::display(&mut history);
        assert!(!history.to_string().contains("gui_webhook_set_status"));
        assert!(!history.to_string().contains(&reference.to_string()));
        docs.accepted(policy, &json!({"turn":{"id":"active"}}), grants)
            .await;
        Self {
            docs,
            binding,
            reference,
            selection,
            context,
        }
    }

    fn request(&self, handled: bool) -> Value {
        json!({"name":"gui_webhook_set_status","arguments":{"threadId":"chat","referenceId":self.reference,
            "handled":handled,"messageIds":[Uuid::new_v4(),Uuid::new_v4()]},
            "_meta":{"x-codex-turn-metadata":{"thread_id":"chat","turn_id":"active"}}})
    }

    async fn local(&self, input: Value, active: Option<&str>) -> Value {
        self.docs
            .update_webhooks(input, active, |_| panic!("unexpected dispatch"))
            .await
    }

    async fn run(&self, input: Value, reply: Value) -> Value {
        let (publish, event) = tokio::sync::oneshot::channel();
        let expected = json!({"module":"webhooks","action":"setStatus","id":self.selection,
            "handled":input["arguments"]["handled"],"messageIds":input["arguments"]["messageIds"]});
        let request = self.docs.update_webhooks(input, Some("active"), |value| {
            assert!(publish.send(value).is_ok());
        });
        let respond = async {
            let event = event.await.unwrap();
            assert_eq!(event.params.as_object().unwrap().len(), 2);
            assert!(event.params["challenge"].is_string());
            let request_id = serde_json::from_value(event.params["requestId"].clone()).unwrap();
            let binding = self.binding;
            assert!(self
                .docs
                .reply(Reply::Claim {
                    request_id,
                    binding: Uuid::new_v4()
                })
                .await
                .is_err());
            let command = self
                .docs
                .reply(Reply::Claim {
                    request_id,
                    binding,
                })
                .await
                .unwrap()
                .data;
            assert_eq!(command, expected);
            let concurrent = self.local(self.request(false), Some("active")).await;
            assert_eq!(concurrent["error"], "updateInProgress");
            let result = serde_json::from_value(reply).unwrap();
            self.docs
                .reply(Reply::Finish {
                    request_id,
                    binding,
                    result,
                })
                .await
                .unwrap();
        };
        tokio::join!(request, respond).0
    }
}

#[tokio::test]
async fn only_an_authenticated_complete_receipt_confirms_the_requested_status() {
    let f = Fixture::new("workspace-write").await;
    assert_eq!(f.context["statusTool"], "codex_gui.gui_webhook_set_status");
    assert_eq!(f.context["threadId"], "chat");
    assert_eq!(f.context["referenceId"], f.reference.to_string());
    for handled in [true, false] {
        let input = f.request(handled);
        let ids = input["arguments"]["messageIds"].clone();
        let result = f
            .run(input.clone(), json!({"status":"updated","messageIds":ids}))
            .await;
        assert_eq!(
            result,
            json!({"status":"updated","messageIds":ids,"handled":handled})
        );
        let partial = f
            .run(
                input.clone(),
                json!({"status":"updated","messageIds":[ids[0]]}),
            )
            .await;
        assert_eq!(
            partial,
            json!({"error":"updateUnconfirmed","messageIds":[ids[0]],"handled":handled})
        );
        let invalid = f
            .run(
                input.clone(),
                json!({"status":"updated","messageIds":[ids[1]]}),
            )
            .await;
        assert_eq!(invalid, json!({"error":"updateUnconfirmed"}));
        assert_eq!(
            f.run(input, json!({"status":"invalid"})).await["error"],
            "invalidRequest"
        );
    }
}

#[tokio::test]
async fn read_only_and_mismatched_turns_cannot_update_messages() {
    let f = Fixture::new("read-only").await;
    assert!(f.context.get("statusTool").is_none());
    assert!(f.context.get("referenceId").is_none());
    assert_eq!(
        f.local(f.request(true), Some("active")).await["error"],
        "readOnly"
    );
    let f = Fixture::new("danger-full-access").await;
    for turn in [None, Some("another")] {
        let mut input = f.request(true);
        input.as_object_mut().unwrap().remove("_meta");
        assert_eq!(f.local(input, turn).await["error"], "readOnly");
    }
    for (field, reason) in [
        ("turn_id", "readOnly"),
        ("thread_id", "referenceUnavailable"),
    ] {
        let mut input = f.request(false);
        input["_meta"]["x-codex-turn-metadata"][field] = json!("another");
        assert_eq!(f.local(input, Some("active")).await["error"], reason);
    }
    f.docs.clear().await;
    assert_eq!(
        f.local(f.request(true), Some("active")).await["error"],
        "referenceUnavailable"
    );
}

#[tokio::test]
async fn rejects_redirected_or_malformed_requests_before_contacting_the_origin() {
    let f = Fixture::new("workspace-write").await;
    let id = Uuid::new_v4();
    let too_many: Vec<_> = (0..=MAX_UPDATES).map(|_| Uuid::new_v4()).collect();
    for (key, value) in [
        ("threadId", json!("other")),
        ("referenceId", json!(id)),
        ("deviceId", json!(id)),
        ("action", json!("remove")),
        ("handled", json!(1)),
        ("messageIds", json!([])),
        ("messageIds", json!(too_many)),
        ("messageIds", json!([id, id])),
        ("messageIds", json!(["unknown"])),
        ("messageIds", json!([Uuid::nil()])),
    ] {
        let mut input = f.request(true);
        input["arguments"][key] = value;
        assert!(f.local(input, Some("active")).await.get("error").is_some());
    }
}

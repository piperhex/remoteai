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
        assert!(!history.to_string().contains("gui_webhook_get_status"));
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

    fn query(&self) -> Value {
        json!({"name":"gui_webhook_get_status","arguments":{"threadId":"chat","referenceId":self.reference},
            "_meta":{"x-codex-turn-metadata":{"thread_id":"chat","turn_id":"active"}}})
    }

    async fn local(&self, input: Value, active: Option<&str>) -> Value {
        self.docs
            .webhook_operation(input, active, |_| panic!("unexpected dispatch"))
            .await
    }

    async fn run(&self, input: Value, reply: Value) -> Value {
        let (publish, mut events) = tokio::sync::mpsc::unbounded_channel();
        let writes = input["name"] == "gui_webhook_set_status";
        let mut expected = json!({"module":"webhooks", "id":self.selection,
            "action":if writes { "setStatus" } else { "getStatus" }});
        for key in ["handled", "messageIds", "offset"] {
            if let Some(value) = input["arguments"].get(key) {
                expected[key] = value.clone();
            }
        }
        let request = self.docs.webhook_operation(input, Some("active"), |value| {
            assert!(publish.send(value).is_ok());
        });
        let respond = async {
            let event = events.recv().await.unwrap();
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
            if writes {
                let concurrent = self.local(self.request(false), Some("active")).await;
                assert_eq!(concurrent["error"], "updateInProgress");
            }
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
    assert!(f.context.get("statusPolicy").is_none());
    assert_eq!(
        f.context["statusQueryTool"],
        "codex_gui.gui_webhook_get_status"
    );
    assert_eq!(f.context["referenceId"], f.reference.to_string());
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

#[tokio::test]
async fn webhook_reconnect_reannounces_only_the_same_unclaimed_challenge() {
    let f = Fixture::new("workspace-write").await;
    let input = f.request(true);
    let ids = input["arguments"]["messageIds"].clone();
    let (publish, mut events) = tokio::sync::mpsc::unbounded_channel();
    let request = f.docs.webhook_operation(input, Some("active"), |event| {
        assert!(publish.send(event).is_ok());
    });
    let reconnect = async {
        let missed = events.recv().await.unwrap();
        let event = events.recv().await.unwrap();
        assert_eq!(missed.params, event.params);
        assert_eq!(event.params.as_object().unwrap().len(), 2);
        let request_id = serde_json::from_value(event.params["requestId"].clone()).unwrap();
        let claim = || Reply::Claim {
            request_id,
            binding: f.binding,
        };
        let command = f.docs.reply(claim()).await.unwrap().data;
        assert_eq!(command["messageIds"], ids);
        assert!(f.docs.reply(claim()).await.is_err());
        let result = serde_json::from_value(json!({"status":"updated","messageIds":ids})).unwrap();
        f.docs
            .reply(Reply::Finish {
                request_id,
                binding: f.binding,
                result,
            })
            .await
            .unwrap();
    };
    let (result, _) = tokio::join!(request, reconnect);
    assert_eq!(
        result,
        json!({"status":"updated","messageIds":ids,"handled":true})
    );
}

#[tokio::test]
async fn webhook_query_is_read_only_and_subset_receipts_are_exact() {
    let f = Fixture::new("read-only").await;
    let a = Uuid::new_v4();
    let b = Uuid::new_v4();
    let reply =
        json!({"status":"statuses","messages":[{"id":a,"handled":true},{"id":b,"handled":null}]});
    assert_eq!(f.run(f.query(), reply.clone()).await, reply);
    let mut subset = f.query();
    subset["arguments"]["messageIds"] = json!([a, b]);
    assert_eq!(f.run(subset.clone(), reply.clone()).await, reply);
    assert_eq!(
        f.run(subset.clone(), json!({"status":"invalid"})).await["error"],
        "invalidRequest"
    );
    for malformed in [
        json!({"status":"updated","messageIds":[a,b]}),
        json!({"status":"statuses","messages":[{"id":a,"handled":true}]}),
        json!({"status":"statuses","messages":[{"id":a,"handled":true},{"id":a,"handled":false}]}),
        json!({"status":"statuses","messages":[{"id":b,"handled":true},{"id":a,"handled":false}]}),
        json!({"status":"statuses","messages":reply["messages"],"nextOffset":2}),
    ] {
        assert_eq!(
            f.run(subset.clone(), malformed).await["error"],
            "referenceUnavailable"
        );
    }
    for bad in [
        json!({"id":a}),
        json!({"id":a,"handled":true,"message":"private"}),
    ] {
        assert!(
            serde_json::from_value::<Outcome>(json!({"status":"statuses","messages":[bad]}))
                .is_err()
        );
    }
    let f = Fixture::new("workspace-write").await;
    assert_eq!(f.run(f.query(), reply.clone()).await, reply);
    assert_eq!(
        f.run(f.request(true), reply).await["error"],
        "updateUnconfirmed"
    );
}

#[tokio::test]
async fn webhook_query_pages_follow_the_original_selection() {
    let f = Fixture::new("workspace-write").await;
    let page: Vec<_> = (0..MAX_QUERIES)
        .map(|_| json!({"id":Uuid::new_v4(),"handled":false}))
        .collect();
    let mut input = f.query();
    input["arguments"]["offset"] = json!(MAX_QUERIES);
    let mut reply = json!({"status":"statuses","messages":page,"nextOffset":2*MAX_QUERIES});
    assert_eq!(f.run(input.clone(), reply.clone()).await, reply);
    reply["nextOffset"] = json!(MAX_QUERIES);
    assert_eq!(f.run(input, reply).await["error"], "referenceUnavailable");
}

#[tokio::test]
async fn webhook_query_rejects_invalid_scopes_and_write_parameters_before_dispatch() {
    let f = Fixture::new("workspace-write").await;
    let id = Uuid::new_v4();
    let many: Vec<_> = (0..=MAX_QUERIES).map(|_| Uuid::new_v4()).collect();
    for (key, value) in [
        ("handled", json!(false)),
        ("handled", json!(null)),
        ("offset", json!(-1)),
        ("messageIds", json!([])),
        ("messageIds", json!(null)),
        ("messageIds", json!(many)),
        ("messageIds", json!([id, id])),
        ("messageIds", json!([Uuid::nil()])),
        ("messageIds", json!(["other"])),
        ("deviceId", json!(id)),
        ("action", json!("setStatus")),
    ] {
        let mut query = f.query();
        query["arguments"][key] = value;
        assert_eq!(
            f.local(query, Some("active")).await["error"],
            "invalidRequest"
        );
    }
    let mut input = f.query();
    input["arguments"]["messageIds"] = json!([id]);
    input["arguments"]["offset"] = json!(0);
    assert_eq!(
        f.local(input, Some("active")).await["error"],
        "invalidRequest"
    );
    let mut input = f.request(true);
    input["name"] = json!("gui_webhook_get_status");
    assert_eq!(
        f.local(input, Some("active")).await["error"],
        "invalidRequest"
    );
    for turn in [None, Some("wrong")] {
        assert_eq!(
            f.local(f.query(), turn).await["error"],
            "referenceUnavailable"
        );
    }
    let mut input = f.query();
    input["arguments"]["threadId"] = json!("different");
    assert_eq!(
        f.local(input, Some("active")).await["error"],
        "referenceUnavailable"
    );
    f.docs.clear().await;
    assert_eq!(
        f.local(f.query(), Some("active")).await["error"],
        "referenceUnavailable"
    );
}

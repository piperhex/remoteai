//! Exercise the host's settings and request journal with a scripted engine and no live conversations.
use super::*;
use crate::codex_gui::{
    model_settings::tests::{corrupt_thread_settings, read_thread_access, save_thread_settings},
    protocol::AccessMode::{self, DangerFullAccess, ReadOnly, WorkspaceWrite},
};

struct Host {
    home: tempfile::TempDir,
    engine: Fake,
}

impl Backend for Host {
    async fn request(&self, method: &str, params: Value) -> Result<Value> {
        self.engine.request(method, params).await
    }

    async fn saved_access(&self, id: &str) -> Result<Option<AccessMode>> {
        read_thread_access(self.home.path(), id).map_err(|_| Error::Storage)
    }

    async fn save_settings(
        &self,
        id: &str,
        model: &ModelSelection,
        access: AccessMode,
    ) -> Result<()> {
        save_thread_settings(self.home.path(), id, model.clone(), Some(access));
        Ok(())
    }

    fn generate_title(&self, id: &str, prompt: String) {
        assert_eq!((id, prompt), ("target", send().message));
    }
}

impl Host {
    fn new() -> Self {
        Self {
            home: tempfile::tempdir().unwrap(),
            engine: Fake(Mutex::new(VecDeque::new())),
        }
    }

    fn with_saved_access(access: Option<AccessMode>) -> Self {
        let host = Self::new();
        save_thread_settings(host.home.path(), "target", selection(), access);
        host
    }

    fn expect(&self, method: &'static str, params: Value, response: Value) {
        self.engine
            .0
            .try_lock()
            .unwrap()
            .push_back((method, params, Ok(response)));
    }

    fn expect_idle(&self, snapshot: &Value) {
        self.expect(
            "thread/read",
            json!({"threadId":"target","includeTurns":true}),
            json!({"thread":snapshot["thread"]}),
        );
        self.expect(
            "thread/resume",
            json!({"threadId":"target"}),
            snapshot.clone(),
        );
    }

    fn expect_restriction(&self, granted: Value) {
        self.expect("thread/settings/update", read_only_update(), json!({}));
        self.expect("thread/resume", json!({"threadId":"target"}), granted);
    }

    async fn claim(&self, mutation: &Mutation) -> journal::Entry {
        let Claim::New(entry) = Journal::default()
            .claim(self.home.path(), mutation)
            .await
            .unwrap()
        else {
            panic!("unexpected duplicate request");
        };
        entry
    }

    async fn append(&self, args: Send) -> Result<Value> {
        let mut entry = self.claim(&Mutation::Send(args.clone())).await;
        let receipt = operations::send(self, args, &mut entry).await;
        assert!(self.engine.0.lock().await.is_empty());
        receipt
    }
}

fn read_only_update() -> Value {
    json!({
        "threadId":"target","sandboxPolicy":{"type":"readOnly","networkAccess":false},
        "approvalPolicy":"on-request","approvalsReviewer":"user",
    })
}

fn snapshot(access: AccessMode) -> Value {
    let mut snapshot = thread(false);
    let mut policy = json!({});
    access.apply_to_turn(&mut policy);
    snapshot["sandbox"] = policy["sandboxPolicy"].take();
    snapshot["approvalPolicy"] = policy["approvalPolicy"].take();
    snapshot["approvalsReviewer"] = policy["approvalsReviewer"].take();
    snapshot
}

async fn prepare_child(
    host: &Host,
    cwd: Option<String>,
    requested: AccessMode,
) -> (operations::PreparedCreate, journal::Entry) {
    let args = protocol::Create {
        request_id: "new-child".into(),
        message: send().message,
        cwd,
        title: None,
        model: None,
        effort: None,
        caller: Some(selection()),
        inherited_access: Some(requested),
    };
    let entry = host.claim(&Mutation::Create(args.clone())).await;
    let prepared = operations::prepare_create(host.home.path().canonicalize().unwrap(), args)
        .await
        .unwrap();
    assert_eq!(prepared.params["sandbox"], json!(requested));
    (prepared, entry)
}

async fn create_child(host: &Host, cwd: Option<String>) {
    let (prepared, mut entry) = prepare_child(host, cwd, DangerFullAccess).await;
    assert_eq!(prepared.params["approvalPolicy"], "never");
    host.expect(
        "thread/start",
        prepared.params.clone(),
        snapshot(DangerFullAccess),
    );
    host.expect(
        "turn/start",
        creation_prompt(),
        json!({"turn":{"id":"first"}}),
    );
    let receipt = operations::create(host, prepared, &mut entry)
        .await
        .unwrap();
    assert_eq!(receipt["status"], "sent");
    assert_eq!(
        host.saved_access("target").await.unwrap(),
        Some(DangerFullAccess)
    );
}

pub(in crate::codex_gui::conversation_tools) async fn append_after_downgrade(args: Send) -> Value {
    let host = Host::new();
    create_child(&host, args.expected_cwd.clone()).await;
    // The child has its own persisted setting. Neither another conversation nor caller metadata can raise it.
    save_thread_settings(
        host.home.path(),
        "caller",
        selection(),
        Some(DangerFullAccess),
    );
    save_thread_settings(host.home.path(), "target", selection(), Some(ReadOnly));
    let mut before = snapshot(DangerFullAccess);
    let mut after = snapshot(ReadOnly);
    before["thread"]["cwd"] = json!(args.expected_cwd);
    after["thread"]["cwd"] = json!(args.expected_cwd);
    host.expect_idle(&before);
    host.expect_restriction(after);
    let mut expected = prompt();
    ReadOnly.apply_to_turn(&mut expected);
    host.expect("turn/start", expected, json!({"turn":{"id":"second"}}));
    let replay = Mutation::Send(args.clone());
    let receipt = host.append(args).await.unwrap();
    let recovered = Journal::default()
        .claim(host.home.path(), &replay)
        .await
        .unwrap();
    assert!(matches!(recovered, Claim::Existing(ref saved) if saved == &receipt));
    assert_eq!(host.saved_access("target").await.unwrap(), Some(ReadOnly));
    assert_eq!(
        host.saved_access("caller").await.unwrap(),
        Some(DangerFullAccess)
    );
    receipt
}

#[tokio::test]
async fn a_read_only_child_rejects_wider_or_incomplete_grants_before_its_first_turn() {
    for (field, value) in [
        ("/sandbox/type", json!("workspaceWrite")),
        ("/sandbox/networkAccess", json!(true)),
        ("/approvalsReviewer", json!("auto_review")),
        ("/approvalPolicy", Value::Null),
    ] {
        let host = Host::new();
        let (prepared, mut entry) = prepare_child(&host, None, ReadOnly).await;
        let mut wider = snapshot(ReadOnly);
        *wider.pointer_mut(field).unwrap() = value;
        host.expect("thread/start", prepared.params.clone(), wider);
        assert!(matches!(
            operations::create(&host, prepared, &mut entry).await,
            Err(Error::Changed)
        ));
        assert_eq!(host.saved_access("target").await.unwrap(), None);
        assert!(host.engine.0.lock().await.is_empty());
    }
}

#[tokio::test]
async fn a_host_can_restrict_a_workspace_child_before_creation() {
    let host = Host::new();
    let (prepared, mut entry) = prepare_child(&host, None, WorkspaceWrite).await;
    let mut restricted = snapshot(ReadOnly);
    restricted["approvalsReviewer"] = json!("auto_review");
    host.expect("thread/start", prepared.params.clone(), restricted);
    host.expect(
        "turn/start",
        creation_prompt(),
        json!({"turn":{"id":"first"}}),
    );
    let receipt = operations::create(&host, prepared, &mut entry)
        .await
        .unwrap();
    assert_eq!(receipt["turnId"], "first");
    assert_eq!(host.saved_access("target").await.unwrap(), Some(ReadOnly));
    assert!(host.engine.0.lock().await.is_empty());
}

#[tokio::test]
async fn mcp_uses_the_childs_saved_access_even_if_the_callers_turn_is_unrestricted() {
    let tool = protocol::parse(&json!({
        "name":"gui_send_message",
        "arguments":{"threadId":"target","requestId":"mcp-follow-up","message":send().message},
        "_meta":{"x-codex-turn-metadata":{"thread_id":"caller","sandbox_mode":"danger-full-access"}}
    }))
    .unwrap();
    let protocol::Tool::Mutate(Mutation::Send(args)) = tool else {
        panic!("expected append")
    };
    let receipt = append_after_downgrade(args).await;
    assert_eq!(
        receipt,
        json!({
            "threadId":"target","requestId":"mcp-follow-up","turnId":"second","status":"sent"
        })
    );
}

#[test]
fn a_remote_append_cannot_supply_a_creation_permission_envelope() {
    let mut message = json!({"name":"gui_send_message", "arguments":{
        "requestId":"remote-append", "threadId":"target", "message":"hello"
    }});
    assert!(remote_host::HostConversationTool::try_from(message.clone()).is_ok());
    message["inheritedAccess"] = json!("danger-full-access");
    assert!(remote_host::HostConversationTool::try_from(message).is_err());
}

#[tokio::test]
async fn matching_host_and_engine_modes_do_not_require_a_settings_change() {
    for access in [ReadOnly, WorkspaceWrite, DangerFullAccess] {
        let host = Host::with_saved_access(Some(access));
        host.expect_idle(&snapshot(access));
        let mut expected = prompt();
        access.apply_to_turn(&mut expected);
        host.expect("turn/start", expected, json!({"turn":{"id":"next"}}));
        assert_eq!(host.append(send()).await.unwrap()["turnId"], "next");
    }
}

#[tokio::test]
async fn a_workspace_downgrade_respects_manual_review_required_by_the_host() {
    let host = Host::with_saved_access(Some(WorkspaceWrite));
    host.expect_idle(&snapshot(DangerFullAccess));
    let mut update = json!({"threadId":"target"});
    WorkspaceWrite.apply_to_turn(&mut update);
    host.expect("thread/settings/update", update, json!({}));
    let mut granted = snapshot(WorkspaceWrite);
    granted["approvalsReviewer"] = json!("user");
    host.expect("thread/resume", json!({"threadId":"target"}), granted);
    let mut expected = prompt();
    WorkspaceWrite.apply_to_turn(&mut expected);
    expected["approvalsReviewer"] = json!("user");
    host.expect("turn/start", expected, json!({"turn":{"id":"manual"}}));
    assert_eq!(host.append(send()).await.unwrap()["turnId"], "manual");
}

#[tokio::test]
async fn a_more_restrictive_engine_grant_is_never_replaced_by_the_saved_mode() {
    for access in [WorkspaceWrite, DangerFullAccess] {
        let host = Host::with_saved_access(Some(access));
        host.expect_idle(&snapshot(ReadOnly));
        let mut expected = prompt();
        ReadOnly.apply_to_turn(&mut expected);
        host.expect("turn/start", expected, json!({"turn":{"id":"restricted"}}));
        assert_eq!(host.append(send()).await.unwrap()["turnId"], "restricted");
    }
}

#[tokio::test]
async fn a_host_that_forbids_approval_requests_retains_that_restriction() {
    let host = Host::with_saved_access(Some(ReadOnly));
    let mut granted = snapshot(ReadOnly);
    granted["approvalPolicy"] = json!("never");
    host.expect_idle(&granted);
    let mut expected = prompt();
    ReadOnly.apply_to_turn(&mut expected);
    expected["approvalPolicy"] = json!("never");
    host.expect("turn/start", expected, json!({"turn":{"id":"restricted"}}));
    assert_eq!(host.append(send()).await.unwrap()["status"], "sent");
}

#[tokio::test]
async fn old_model_only_settings_leave_the_existing_engine_permissions_untouched() {
    let host = Host::with_saved_access(None);
    host.expect_idle(&snapshot(WorkspaceWrite));
    host.expect("turn/start", prompt(), json!({"turn":{"id":"legacy"}}));
    assert_eq!(host.append(send()).await.unwrap()["turnId"], "legacy");
    assert_eq!(host.saved_access("target").await.unwrap(), None);
}

#[tokio::test]
async fn unreadable_settings_do_not_inherit_the_engines_full_access() {
    let host = Host::with_saved_access(Some(ReadOnly));
    corrupt_thread_settings(host.home.path(), "target");
    host.expect_idle(&snapshot(DangerFullAccess));
    assert!(matches!(host.append(send()).await, Err(Error::Storage)));
}

#[tokio::test]
async fn an_engine_without_settings_updates_does_not_start_a_full_access_turn() {
    let host = Host::with_saved_access(Some(ReadOnly));
    host.expect_idle(&snapshot(DangerFullAccess));
    host.engine.0.lock().await.push_back((
        "thread/settings/update",
        read_only_update(),
        Err(Error::Gui(crate::codex_gui::GuiError::Rpc)),
    ));
    assert!(matches!(host.append(send()).await, Err(Error::Gui(_))));
}

#[tokio::test]
async fn a_successful_settings_rpc_cannot_substitute_for_the_engines_grant() {
    for (field, value) in [
        ("/sandbox/type", json!("dangerFullAccess")),
        ("/sandbox/type", json!("externalSandbox")),
        ("/sandbox/networkAccess", json!(true)),
        ("/approvalPolicy", json!("unknown")),
        ("/approvalPolicy", Value::Null),
        ("/approvalsReviewer", json!("auto_review")),
        ("/thread/id", json!("other")),
        ("/thread/status/type", json!("active")),
    ] {
        let host = Host::with_saved_access(Some(ReadOnly));
        let mut changed = snapshot(ReadOnly);
        *changed.pointer_mut(field).unwrap() = value;
        host.expect_idle(&snapshot(DangerFullAccess));
        host.expect_restriction(changed);
        assert!(
            host.append(send()).await.is_err(),
            "unexpected grant for {field}"
        );
    }
}

#[tokio::test]
async fn webhook_rechecks_the_project_after_the_engine_applies_the_downgrade() {
    let host = Host::with_saved_access(Some(ReadOnly));
    let mut args = send();
    args.expected_cwd = Some("project".to_owned());
    let mut before = snapshot(DangerFullAccess);
    before["thread"]["cwd"] = json!("project");
    let mut after = snapshot(ReadOnly);
    after["thread"]["cwd"] = json!("other");
    host.expect_idle(&before);
    host.expect_restriction(after);
    assert!(matches!(
        host.append(args).await,
        Err(Error::ProjectMismatch)
    ));
}

#[tokio::test]
async fn active_turns_are_steered_without_applying_a_pending_downgrade() {
    for became_active in [false, true] {
        let host = Host::with_saved_access(Some(ReadOnly));
        host.expect(
            "thread/read",
            json!({"threadId":"target","includeTurns":true}),
            thread(!became_active),
        );
        if became_active {
            host.expect("thread/resume", json!({"threadId":"target"}), thread(true));
        }
        let mut expected = prompt();
        expected["expectedTurnId"] = json!("turn-one");
        host.expect("turn/steer", expected, json!({"turnId":"turn-one"}));
        assert_eq!(host.append(send()).await.unwrap()["status"], "steered");
        assert_eq!(host.saved_access("target").await.unwrap(), Some(ReadOnly));
    }
}

use super::*;

#[path = "cli_test.rs"]
mod cli;
use crate::codex_gui::protocol::GuiRequest;
use serde_json::json;

fn key(id: Uuid, path: &str) -> String {
    format!("{}{id}/{path}", project::PREFIX)
}

#[test]
fn windows_files_are_relative_to_the_selected_device_and_do_not_require_local_files() {
    let pc = Uuid::new_v4();
    let root = key(pc, r"F:\代码\Example");
    assert_eq!(
        inputs::relative(&root, &key(pc, "f:/代码/example/src/file.ts")).unwrap(),
        "src/file.ts"
    );
    for other in [
        key(Uuid::new_v4(), "F:/代码/example/a.ts"),
        key(pc, "F:/代码/example2/file.ts"),
        key(pc, "F:/代码/example/../file.ts"),
        "F:/代码/example/file.ts".into(),
    ] {
        assert!(inputs::relative(&root, &other).is_err());
    }
    let mut request: GuiRequest =
        serde_json::from_value(json!({"operation":"send","threadId":"abc",
        "text":"test","images":[],"attachments":[{"kind":"file","name":"file.ts",
        "path":key(pc,"F:/代码/example/src/file.ts")}]}))
        .unwrap();
    inputs::prepare(&mut request, &root).unwrap();
    let (_, params) = request.into_rpc().unwrap();
    let input = params["input"].to_string();
    assert!(input.contains("src/file.ts"));
    assert!(!input.contains(&pc.to_string()));
    assert!(!input.contains("F:"));
    assert!(
        serde_json::from_value::<GuiRequest>(json!({"operation":"send","threadId":"abc",
        "text":"test","images":[],"attachments":[{"kind":"projectFile","path":"x","name":"x"}]}))
        .is_err()
    );
}

#[test]
fn restores_a_bound_thread_and_hides_the_scratch_directory_on_every_surface() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let thread = Uuid::new_v4().to_string();
    let binding = Binding {
        key: key(Uuid::new_v4(), "F:/work"),
        grant: Uuid::new_v4(),
        folder: Uuid::new_v4(),
    };
    fs::create_dir(binding.directory(&root)).unwrap();
    fs::create_dir_all(root.join(RECORDS)).unwrap();
    remember(&root, &thread, &binding).unwrap();
    index()
        .unwrap()
        .threads
        .remove(&(scope(&root), thread.clone()));
    load(&root).unwrap();
    for method in ["thread/resume", "turn/start", "thread/fork"] {
        let resolved = lookup(&root, method, &json!({"threadId":thread}))
            .unwrap()
            .unwrap();
        assert_eq!(resolved.grant, binding.grant);
        assert!(lookup(
            &root,
            method,
            &json!({"threadId":thread,"cwd":"D:/different"})
        )
        .is_err());
    }
    let item = json!({"id":thread,"cwd":binding.cwd(&root)});
    let mut history = json!({"thread":item,"data":[item]});
    crate::codex_gui::workspaces::hide_project_paths(&mut history, &root);
    assert_eq!(history["thread"]["cwd"], binding.key);
    assert_eq!(history["data"][0]["cwd"], binding.key);
    let mut resume: GuiRequest =
        serde_json::from_value(json!({"operation":"resume","threadId":thread,
        "access":"read-only","cwd":binding.key}))
        .unwrap();
    prepare_existing(&mut resume, &root).unwrap();
    assert_eq!(resume.into_rpc().unwrap().1["cwd"], binding.cwd(&root));
}

#[test]
fn corrupt_metadata_disables_only_the_affected_conversation() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let bad = Uuid::new_v4().to_string();
    fs::create_dir(root.join(RECORDS)).unwrap();
    fs::write(root.join(RECORDS).join(format!("{bad}.json")), b"{").unwrap();
    load(root).unwrap();
    assert!(lookup(root, "thread/resume", &json!({"threadId":bad})).is_err());
    assert!(lookup(root, "turn/start", &json!({"threadId":"ordinary"}))
        .unwrap()
        .is_none());
}

#[test]
fn access_is_limited_to_one_active_turn_and_one_project() {
    let id = Uuid::new_v4();
    let owner = Uuid::new_v4().to_string();
    assert!(!permitted(id, "project_read"));
    begin(&owner, id, "chat", false).unwrap();
    assert!(permitted(id, "project_list"));
    assert!(permitted(id, "project_read"));
    assert!(begin(&owner, id, "chat", true).is_err());
    for tool in [
        "project_edit",
        "project_write",
        "project_execute",
        "browser_open",
    ] {
        assert!(!permitted(id, tool));
    }
    completed(&owner, &json!({"threadId":"chat"}));
    assert!(!permitted(id, "project_list"));
    begin(&owner, id, "chat", true).unwrap();
    assert!(permitted(id, "project_write"));
    assert!(!permitted(Uuid::new_v4(), "project_write"));
    disconnected(&owner);
    assert!(!permitted(id, "project_write"));
}

#[test]
fn project_isolation_keeps_restricted_approval_bans_during_resume_and_append() {
    for (mode, policy) in [
        ("read-only", "readOnly"),
        ("workspace-write", "workspaceWrite"),
        ("danger-full-access", "dangerFullAccess"),
    ] {
        let mut resume = json!({"sandbox":mode, "approvalPolicy":"never"});
        settings::configure(
            &mut resume,
            &json!({"config":{"mcp_servers":{}}}),
            project::Launch {
                command: "app".into(),
                argument: "--opaque".into(),
            },
        )
        .unwrap();
        let mut turn = json!({"sandboxPolicy":{"type":policy}, "approvalPolicy":"never"});
        settings::isolate_turn(&mut turn);
        let expected = if policy == "dangerFullAccess" {
            "on-request"
        } else {
            "never"
        };
        assert_eq!(resume["approvalPolicy"], expected);
        assert_eq!(turn["approvalPolicy"], expected);
    }
}

#[test]
fn thread_config_preserves_context_and_removes_agent_local_capabilities() {
    let mut params = json!({"config":{"model_context_window":200000},"model":"test","approvalPolicy":"on-request"});
    let helper = project::Launch {
        command: "app".into(),
        argument: "--opaque".into(),
    };
    settings::configure(
        &mut params,
        &json!({"config":{"mcp_servers":{"codex_gui":{},"example":{}}}}),
        helper,
    )
    .unwrap();
    assert_eq!(params["config"]["model_context_window"], 200000);
    assert_eq!(params["config"]["features.shell_tool"], false);
    assert_eq!(params["config"]["mcp_servers.example.enabled"], false);
    assert_eq!(params["config"]["mcp_servers.codex_gui.enabled"], false);
    assert_eq!(
        params["config"]["mcp_servers.remoteai_project.required"],
        true
    );
    assert_eq!(
        params["config"]["mcp_servers.remoteai_project.default_tools_approval_mode"],
        "prompt"
    );
    assert_eq!(params["approvalPolicy"], "on-request");
    let mut full = json!({"approvalPolicy":"never","approvalsReviewer":"user",
        "sandboxPolicy":{"type":"dangerFullAccess"}});
    assert!(settings::isolate_turn(&mut full));
    assert_eq!(full["approvalPolicy"], "on-request");
    let mut reviewed = json!({"approvalPolicy":"on-request","approvalsReviewer":"auto_review",
        "sandboxPolicy":{"type":"workspaceWrite"}});
    assert!(settings::isolate_turn(&mut reviewed));
    assert_eq!(reviewed["approvalsReviewer"], "auto_review");
    for mode in ["workspaceWrite", "dangerFullAccess", "readOnly", "unknown"] {
        let mut turn = json!({"sandboxPolicy":{"type":mode}});
        assert_eq!(
            settings::isolate_turn(&mut turn),
            matches!(mode, "workspaceWrite" | "dangerFullAccess")
        );
        assert_eq!(turn["sandboxPolicy"]["type"], "readOnly");
        assert_eq!(turn["environments"], json!([]));
    }
}

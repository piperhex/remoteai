use super::*;
use serde_json::json;
use std::sync::mpsc;

fn request(ticket: Uuid) -> RunRequest {
    RunRequest {
        device_id: Uuid::new_v4(),
        identity: GuiCloudIdentity {
            base_url: "https://cloud.test".into(),
            user_id: "test".into(),
        },
        ticket,
    }
}

fn action(ticket: Uuid) -> CommandRequest {
    let ToolRequest::Execute { request } = request(ticket).command() else {
        panic!("expected remote-command execution");
    };
    request.command
}

#[test]
fn enabled_by_default_respects_explicit_preferences_and_fails_closed_on_damage() {
    let file = std::env::temp_dir().join(format!("agent-setting-{}.json", Uuid::new_v4()));
    assert!(preference(&file, None).unwrap());
    assert!(!file.exists());
    assert!(!preference(&file, Some(false)).unwrap());
    assert!(!preference(&file, None).unwrap());
    assert!(preference(&file, Some(true)).unwrap());
    assert!(preference(&file, None).unwrap());
    fs::write(&file, b"\"true\"").unwrap();
    assert!(preference(&file, None).is_err());
    fs::remove_file(file).unwrap();
}

#[test]
fn only_the_exact_reserved_command_runs_once_and_returns_a_bound_receipt() {
    let (tx, rx) = mpsc::channel();
    let pending = Actions::default();
    let id = pending
        .reserve(move |id| tx.send(id).map_err(|_| RemoteError::Execution))
        .unwrap();
    let call = request(id);
    let command = action(id);
    assert!(is_action(&command));
    assert!(command.command.starts_with('#'));
    assert!(!command.command.contains("cloud.test"));
    assert!(rx.try_recv().is_err());
    let mut malformed = command.clone();
    malformed.command.push_str("\nwhoami");
    assert!(pending.execute(&malformed).is_err());
    malformed = command.clone();
    malformed.cwd = Some("/tmp".into());
    assert!(pending.execute(&malformed).is_err());
    assert!(pending.execute(&action(Uuid::new_v4())).is_err());
    assert!(rx.try_recv().is_err());
    let receipt = pending.execute(&command).unwrap();
    assert_eq!(rx.recv().unwrap(), id);
    assert!(pending.execute(&command).is_err());
    let ok = json!({"deviceId":call.device_id,"data":receipt,"error":""});
    call.check_receipt(&ok).unwrap();
    for (pointer, value) in [
        ("/deviceId", json!(Uuid::new_v4())),
        ("/error", json!("rejected")),
        ("/data/stdout", json!("")),
        ("/data/exitCode", json!(1)),
        ("/data/truncated", json!(true)),
        ("/data/timedOut", json!(true)),
    ] {
        let mut reply = ok.clone();
        *reply.pointer_mut(pointer).unwrap() = value;
        assert!(call.check_receipt(&reply).is_err());
    }
}

#[test]
fn stale_or_discarded_commands_cannot_be_run_and_pending_actions_are_bounded() {
    let pending = Actions::default();
    let never = |_| panic!("unexpected execution");
    let discarded = pending.reserve(never).unwrap();
    pending.remove(discarded).unwrap();
    assert!(pending.execute(&action(discarded)).is_err());
    let expired = pending.reserve(never).unwrap();
    pending.0.lock().unwrap().get_mut(&expired).unwrap().created -= PENDING_FOR;
    assert!(pending.execute(&action(expired)).is_err());
    for _ in 0..MAX_CONCURRENT_COMMANDS {
        pending.reserve(never).unwrap();
    }
    assert!(matches!(pending.reserve(never), Err(RemoteError::Busy)));
}

#[test]
fn ipc_is_not_a_shell_or_an_arbitrary_destination() {
    let call = request(Uuid::new_v4());
    let mut data = json!({"identity":call.identity,"deviceId":call.device_id,"ticket":call.ticket});
    assert!(serde_json::from_value::<RunRequest>(data.clone()).is_ok());
    data["command"] = json!("whoami");
    assert!(serde_json::from_value::<RunRequest>(data.clone()).is_err());
    data.as_object_mut().unwrap().remove("command");
    data["ticket"] = json!("id; whoami");
    assert!(serde_json::from_value::<RunRequest>(data).is_err());
}

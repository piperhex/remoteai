use super::*;
use crate::remote_command::project::Target;

fn grant() -> Grant {
    Grant {
        home: "home".into(),
        generation: "test".into(),
        read_only: false,
        codex: false,
        target: Target {
            identity: crate::cloud::GuiCloudIdentity {
                base_url: "https://test.invalid".into(),
                user_id: "test".into(),
            },
            device_id: Uuid::new_v4(),
            cwd: "F:/projects/windows".into(),
        },
    }
}

#[test]
fn commands_run_only_at_the_bound_device_and_directory() {
    let mut grant = grant();
    let args = json!({"command":"git status","timeoutSeconds":40});
    let ToolRequest::Execute { request } = command(&grant, args.clone()).unwrap() else {
        panic!()
    };
    assert_eq!(request.device_id, grant.target.device_id.to_string());
    assert_eq!(request.command.cwd.as_deref(), Some("F:/projects/windows"));
    assert_eq!(request.command.timeout_seconds, 40);
    for extra in ["cwd", "deviceId", "shell", "grant"] {
        let mut tampered = args.clone();
        tampered[extra] = json!("other");
        assert!(command(&grant, tampered).is_err());
    }
    assert!(command(
        &grant,
        json!({"command":"# remoteai-agent-hub-v1 run ticket"})
    )
    .is_err());
    grant.read_only = true;
    assert!(command(&grant, args).is_err());
}

#[test]
fn chrome_and_file_tools_are_scoped_and_preserve_image_content() {
    let tools = definitions(false).unwrap();
    for name in [
        "browser_list",
        "browser_snapshot",
        "browser_screenshot",
        "browser_finish",
        "project_read",
        "project_write",
        "project_execute",
    ] {
        assert!(tools["tools"]
            .as_array()
            .unwrap()
            .iter()
            .any(|tool| tool["name"] == name));
    }
    let plan = definitions(true).unwrap();
    let readers = plan["tools"].as_array().unwrap();
    assert_eq!(readers.len(), 2);
    for reader in readers {
        assert!(matches!(
            reader["name"].as_str(),
            Some("project_list" | "project_read")
        ));
        assert_eq!(reader["annotations"]["readOnlyHint"], true);
    }
    let edit = json!({"method":"tools/call","params":{"name":"project_edit","arguments":{}}});
    assert!(dispatch(&edit, true, |_, _| panic!("plan cannot edit")).is_err());
    let request = json!({"method":"tools/call","params":{"name":"browser_screenshot","arguments":{"tabId":5}}});
    assert!(dispatch(&request, true, |_, _| panic!()).is_err());
    let response = dispatch(&request, false, |name, args| {
        assert_eq!(name, "browser_screenshot");
        assert_eq!(args["tabId"], 5);
        Ok(json!({"result":{"content":[{"type":"image","mimeType":"image/png","data":"demo"}]}}))
    })
    .unwrap();
    assert_eq!(response["content"][0]["data"], "demo");
    let unknown = json!({"method":"tools/call","params":{"name":"remote_execute"}});
    assert!(dispatch(&unknown, false, |_, _| panic!()).is_err());
}

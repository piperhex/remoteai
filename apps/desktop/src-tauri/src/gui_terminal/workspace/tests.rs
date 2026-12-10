use super::super::{links::LinkState, types::TerminalEvent, TerminalState};
use super::*;
use tauri::test::{mock_builder, mock_context, noop_assets};

fn request(value: Value) -> Request {
    serde_json::from_value(value).unwrap()
}

fn test_app() -> tauri::App<tauri::test::MockRuntime> {
    let mut context = mock_context(noop_assets());
    context.config_mut().identifier =
        format!("com.remoteai.terminal-test.{}", uuid::Uuid::new_v4());
    let app = mock_builder()
        .manage(Registry::default())
        .manage(Arc::new(TerminalState::default()))
        .manage(Arc::new(LinkState::default()))
        .build(context)
        .unwrap();
    let route = crate::models::AppSettings {
        cloud_base_url: Some("https://example.test/api".into()),
        cloud_user_id: Some("owner".into()),
        ..Default::default()
    };
    crate::cloud::initialize_push_routing(app.handle(), &route);
    app
}

fn identity() -> Option<GuiCloudIdentity> {
    Some(GuiCloudIdentity {
        base_url: "https://example.test/api".into(),
        user_id: "owner".into(),
    })
}

#[tokio::test]
async fn local_hosted_and_peer_share_a_real_pty_and_independent_cursors() {
    let app = test_app();
    let owner = local_owner(app.handle(), identity()).await.unwrap();
    assert!(owner
        .as_ref()
        .unwrap()
        .contains("wss://example.test/api/device-chat"));
    let project = std::env::temp_dir().to_string_lossy().to_string();
    let open = || {
        request(json!({"operation":"guiTerminalOpen","cwd":project,"size":{"cols":80,"rows":24}}))
    };
    let list = || request(json!({"operation":"guiTerminalList","cwd":project}));
    let info = local(app.handle().clone(), identity(), open())
        .await
        .unwrap();
    let id = &info["id"];
    assert_eq!(
        execute(app.handle(), owner.clone(), list()).await.unwrap()[0],
        info
    );
    assert_eq!(
        execute(app.handle(), Some("other".into()), list())
            .await
            .unwrap(),
        json!([])
    );
    let read = || request(json!({"operation":"guiTerminalRead","id":id,"cursor":0}));
    assert_eq!(
        execute(app.handle(), Some("other".into()), read())
            .await
            .unwrap()["found"],
        false
    );
    #[cfg(windows)]
    wait_for_text(app.handle(), &owner, id, ">").await;
    #[cfg(windows)]
    let command = "Write-Output ('shared_' + 'pty_probe')\r";
    #[cfg(not(windows))]
    let command = "printf '%s%s\\n' shared_ pty_probe\r";
    let write = request(json!({"operation":"guiTerminalWrite","id":id,"data":command}));
    execute(app.handle(), owner.clone(), write).await.unwrap();
    wait_for_text(app.handle(), &owner, id, "shared_pty_probe").await;
    let replay = local(app.handle().clone(), identity(), read())
        .await
        .unwrap();
    assert!(output_text(&replay).contains("shared_pty_probe"));
    assert_eq!(
        replay["events"][0],
        json!({"type":"grid","size":{"cols":80,"rows":24}})
    );
    let peer = execute(app.handle(), owner.clone(), open()).await.unwrap();
    assert_eq!(
        local(app.handle().clone(), identity(), list())
            .await
            .unwrap(),
        json!([info, peer])
    );
    for shell in [info, peer] {
        let close = request(json!({"operation":"guiTerminalClose","id":shell["id"]}));
        local(app.handle().clone(), identity(), close)
            .await
            .unwrap();
    }
    assert_eq!(
        execute(app.handle(), owner, list()).await.unwrap(),
        json!([])
    );
    cleanup_app(app);
}

fn cleanup_app(app: tauri::App<tauri::test::MockRuntime>) {
    let directory = app.path().app_data_dir().unwrap();
    assert!(directory
        .file_name()
        .unwrap()
        .to_string_lossy()
        .starts_with("com.remoteai.terminal-test."));
    std::fs::remove_dir_all(directory).unwrap();
}

fn output_text(read: &Value) -> String {
    let bytes: Vec<_> = read["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|e| e["data"].as_array())
        .flatten()
        .map(|n| n.as_u64().unwrap() as u8)
        .collect();
    String::from_utf8_lossy(&bytes).into_owned()
}

async fn wait_for_text<R: tauri::Runtime>(
    app: &AppHandle<R>,
    owner: &Option<String>,
    id: &Value,
    text: &str,
) {
    let mut answered = 0;
    tokio::time::timeout(std::time::Duration::from_secs(120), async {
        loop {
            let read = request(json!({"operation":"guiTerminalRead","id":id,"cursor":0}));
            let output = output_text(&execute(app, owner.clone(), read).await.unwrap());
            if output.contains(text) {
                return;
            }
            let queries = output.matches("\x1b[6n").count();
            if queries > answered {
                answered = queries;
                let response =
                    request(json!({"operation":"guiTerminalWrite","id":id,"data":"\x1b[1;1R"}));
                execute(app, owner.clone(), response).await.unwrap();
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
    })
    .await
    .unwrap();
}

#[test]
fn output_survives_disconnect_and_retains_exit_with_bounded_history() {
    let output = Output::default();
    assert!(output.push(TerminalEvent::Grid {
        size: super::super::types::TerminalSize { cols: 42, rows: 35 }
    }));
    assert!(output.push(TerminalEvent::Output {
        data: vec![65; 1024 * 1024]
    }));
    let first = output.read(Some(0)).unwrap();
    assert_eq!(first["truncated"], true);
    assert_eq!(first, output.read(Some(0)).unwrap());
    assert_eq!(
        first["events"][1]["data"].as_array().unwrap().len(),
        32 * 1024
    );
    assert_eq!(
        first["events"][0],
        json!({"type":"grid","size":{"cols":42,"rows":35}})
    );
    let cursor = output.start_lease().unwrap();
    assert!(output.push(TerminalEvent::Exit { code: Some(0) }));
    assert!(output.exited());
    assert_eq!(
        output.read(Some(cursor)).unwrap()["events"][0]["type"],
        "exit"
    );
}

#[test]
fn windows_project_aliases_and_posix_case_are_preserved() {
    for (path, canonical) in [
        (r"\\?\F:\Projects\Demo\", "f:/projects/demo"),
        (r"\\?\UNC\server\share\Demo", "//server/share/demo"),
        ("/", "/"),
        ("", ""),
    ] {
        assert_eq!(protocol::project_key(path), canonical);
    }
    assert_ne!(
        protocol::project_key("/Demo"),
        protocol::project_key("/demo")
    );
}

#[path = "script_tests.rs"]
mod script_tests;

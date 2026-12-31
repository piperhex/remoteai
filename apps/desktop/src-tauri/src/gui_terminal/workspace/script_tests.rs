use super::*;
use std::{
    future::Future,
    path::{Path, PathBuf},
    task::{Context, Waker},
    time::Duration,
};
use tauri::test::MockRuntime;

struct Package {
    project: tempfile::TempDir,
    directory: PathBuf,
}

impl Package {
    fn new() -> Self {
        let project = tempfile::tempdir().unwrap();
        let directory = project.path().join("sub package");
        std::fs::create_dir(&directory).unwrap();
        std::fs::write(
            directory.join("package.json"),
            r#"{"scripts":{"dev":"node server.cjs"}}"#,
        )
        .unwrap();
        std::fs::write(
            directory.join("server.cjs"),
            r#"
          const server = require('net').createServer().listen(0, '127.0.0.1', () => {
            require('fs').appendFileSync('starts', server.address().port + '\n');
            console.log('script-server-ready');
          });
        "#,
        )
        .unwrap();
        Self { project, directory }
    }

    fn open(&self) -> Request {
        request(
            json!({"operation":"guiTerminalOpen","cwd":self.directory,"projectCwd":self.project.path(),
            "npmScript":"dev","size":{"cols":80,"rows":24}}),
        )
    }
}

fn list(project: &Path) -> Request {
    request(json!({"operation":"guiTerminalList","cwd":project}))
}

async fn stop_from_peer(app: &AppHandle<MockRuntime>, owner: &str, id: &Value) {
    peer(
        app,
        owner.to_owned(),
        request(json!({"operation":"guiTerminalClose","id":id})),
    )
    .await
    .unwrap();
}

#[tokio::test]
async fn concurrent_package_script_launches_share_one_process_and_stop_it_from_either_client() {
    let app = test_app();
    let host = app.handle();
    let package = Package::new();
    let owner = local_owner(host, identity()).await.unwrap().unwrap();
    assert!(peer(host, "transient-peer".into(), package.open())
        .await
        .is_err());
    let (desktop, remote) = tokio::join!(
        local(host.clone(), identity(), package.open()),
        peer(host, owner.clone(), package.open())
    );
    let info = desktop.unwrap();
    assert_eq!(info, remote.unwrap());
    let id = &info["id"];
    assert_eq!(info["npmScriptCwd"], json!(package.directory));
    assert_eq!(info["projectCwd"], json!(package.project.path()));
    assert_eq!(
        local(host.clone(), identity(), list(&package.directory))
            .await
            .unwrap(),
        json!([])
    );
    wait_for_text(host, &Some(owner.clone()), id, "script-server-ready").await;
    let read = || request(json!({"operation":"guiTerminalRead","id":id,"cursor":0}));
    let replay = peer(host, owner.clone(), read()).await.unwrap();
    assert!(output_text(&replay).contains("script-server-ready"));
    assert!(
        output_text(&local(host.clone(), identity(), read()).await.unwrap())
            .contains("script-server-ready")
    );
    let port: u16 = std::fs::read_to_string(package.directory.join("starts"))
        .unwrap()
        .trim()
        .parse()
        .unwrap();
    assert!(std::net::TcpListener::bind(("127.0.0.1", port)).is_err());
    stop_from_peer(host, &owner, id).await;
    tokio::time::timeout(Duration::from_secs(5), async {
        while std::net::TcpListener::bind(("127.0.0.1", port)).is_err() {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(
        local(host.clone(), identity(), list(package.project.path()))
            .await
            .unwrap(),
        json!([])
    );
    cleanup_app(app);
}

#[tokio::test]
async fn a_package_script_stays_owned_when_its_opening_client_disappears() {
    let app = test_app();
    let host = app.handle();
    let package = Package::new();
    let owner = local_owner(host, identity()).await.unwrap().unwrap();
    let key = scripts::Key::new(
        Some(owner.clone()),
        &package.project.path().to_string_lossy(),
        &package.directory.to_string_lossy(),
        "dev",
    );
    {
        let gate = host.state::<Registry>().script_gate(&key).unwrap();
        let _guard = gate.lock().unwrap();
        let mut caller = std::pin::pin!(local(host.clone(), identity(), package.open()));
        assert!(caller
            .as_mut()
            .poll(&mut Context::from_waker(Waker::noop()))
            .is_pending());
        // Drop the caller before allowing the host worker to start the script.
    }
    let saved = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let sessions = peer(host, owner.clone(), list(package.project.path()))
                .await
                .unwrap();
            if let Some(info) = sessions.as_array().unwrap().first() {
                break info.clone();
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(
        peer(host, owner.clone(), package.open()).await.unwrap(),
        saved
    );
    wait_for_text(
        host,
        &Some(owner.clone()),
        &saved["id"],
        "script-server-ready",
    )
    .await;
    stop_from_peer(host, &owner, &saved["id"]).await;
    cleanup_app(app);
}

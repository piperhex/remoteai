//! Exercises the real app-server with disposable credentials and a loopback project endpoint.
use super::*;
use crate::codex_gui::protocol::AccessMode;

#[test]
#[ignore = "requires CODEX_GUI_TEST_CLI, Node.js, and the debug desktop executable"]
fn real_codex_uses_the_project_server_across_a_cold_resume() {
    let exe = std::env::var_os("CODEX_GUI_TEST_CLI").expect("Use the installed GUI CLI");
    let binary = std::env::current_exe()
        .unwrap()
        .parent()
        .unwrap()
        .parent()
        .unwrap()
        .join(format!("csw{}", std::env::consts::EXE_SUFFIX));
    assert!(binary.is_file());
    let test = tempfile::tempdir().unwrap();
    let root = test.path();
    let grant = Uuid::new_v4();
    let session = |servers: Value| {
        let launch = project::Launch {
            command: binary.to_string_lossy().to_string(),
            argument: format!("--remote-project-mcp={grant}"),
        };
        let effective = json!({"config":{"mcp_servers":servers}});
        let mut options = json!({"cwd":root.join("scratch"),"model":"gui-fixture"});
        AccessMode::DangerFullAccess.apply_to_thread(&mut options);
        settings::configure(&mut options, &effective, launch).unwrap();
        options
    };
    let options = session(json!({"codex_gui":{},"vm_files":{}}));
    let resumed = session(json!({"codex_gui":{},"vm_files":{},"new_observer":{}}));
    let mut turn = json!({});
    AccessMode::DangerFullAccess.apply_to_turn(&mut turn);
    assert!(settings::isolate_turn(&mut turn));
    let params = json!({"options":options,"resumed":resumed,"turn":turn,"grant":grant});
    fs::write(
        root.join("params.json"),
        serde_json::to_vec(&params).unwrap(),
    )
    .unwrap();
    let checkout = root.join("storefront");
    let scratch = root.join("scratch");
    fs::create_dir(&checkout).unwrap();
    fs::create_dir(&scratch).unwrap();
    fs::write(checkout.join("README.md"), "before").unwrap();
    fs::write(scratch.join("README.md"), "agent copy").unwrap();
    run_fixture(root, &checkout, &exe);
    assert_eq!(
        fs::read_to_string(checkout.join("README.md")).unwrap(),
        "after"
    );
    assert_eq!(
        fs::read_to_string(scratch.join("README.md")).unwrap(),
        "agent copy"
    );
}

fn run_fixture(root: &Path, checkout: &Path, exe: &std::ffi::OsStr) {
    use std::{
        io::{BufRead, BufReader, Write},
        process::{Command, Stdio},
    };
    let script = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../scripts/fixtures/codex-project-checkout.mjs");
    let mut child = Command::new("node")
        .arg(script)
        .arg(root)
        .env("CODEX_GUI_TEST_CLI", exe)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    let requests = BufReader::new(child.stdout.take().unwrap());
    let mut routed = Vec::new();
    for message in requests.lines() {
        let mut call: Value = serde_json::from_str(&message.unwrap()).unwrap();
        let name = call["name"].as_str().unwrap().to_owned();
        let response = crate::codex_gui::agent_project_file(
            checkout.to_str().unwrap(),
            &name,
            call["arguments"].take(),
        )
        .unwrap();
        writeln!(input, "{response}").unwrap();
        input.flush().unwrap();
        routed.push(name);
    }
    assert!(child.wait().unwrap().success());
    assert_eq!(
        routed,
        [
            "project_list",
            "project_read",
            "project_edit",
            "project_read"
        ]
    );
}

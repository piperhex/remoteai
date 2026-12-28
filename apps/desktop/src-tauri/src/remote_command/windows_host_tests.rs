use super::*;

// Use the hidden shell's own pipes. A service must still be able to log after its launcher exits.
const LAUNCH: &str = r#"
$ErrorActionPreference = 'Stop'
$script = '-NoProfile -NonInteractive -Command while (!(Test-Path go)) { Start-Sleep -Milliseconds 100 }; ' +
    '[Console]::Error.WriteLine((''e'' * 200000)); [Console]::WriteLine((''o'' * 200000)); ' +
    'Set-Content -LiteralPath logged -Value done; Start-Sleep -Seconds 30'
$process = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList $script -NoNewWindow -PassThru
$process.Id | Set-Content -LiteralPath child.pid -Encoding Ascii
Write-Output $process.Id
"#;

fn submit(host: &mut CommandHost, fixture: &Fixture, id: &str, script: &str) {
    let request = CommandRequest {
        command: script.into(),
        cwd: Some(fixture.root.to_string_lossy().into_owned()),
        shell: Shell::Auto,
        timeout_seconds: 20,
    };
    assert!(host
        .request_with_grant(id.into(), request, (1, fixture.grant()))
        .is_none());
    wait_until(|| EXECUTING.load(Ordering::Acquire) == 0);
}

fn launch(host: &mut CommandHost, fixture: &Fixture, id: &str) -> sysinfo::Pid {
    submit(host, fixture, id, LAUNCH);
    let reply = wait_reply(host).remove(0);
    assert_eq!(reply["data"]["exitCode"], 0, "{reply}");
    assert!(host.active.is_empty());
    assert!(host.background[id].processes.active());
    let pid = reply["data"]["stdout"]
        .as_str()
        .unwrap()
        .trim()
        .parse()
        .unwrap();
    sysinfo::Pid::from_u32(pid)
}

fn stopped(pid: sysinfo::Pid) -> bool {
    let mut system = sysinfo::System::new();
    system.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[pid]), true);
    system.process(pid).is_none()
}

#[test]
fn background_logs_do_not_block_the_next_command_or_survive_disconnect() {
    let _slots = TEST_SLOTS.lock().unwrap();
    let fixture = Fixture::new();
    let mut host = CommandHost::new(Default::default());
    let pid = launch(&mut host, &fixture, "preview");
    submit(
        &mut host,
        &fixture,
        "probe",
        r#"
        Set-Content -LiteralPath go -Value ready
        while (!(Test-Path logged)) { Start-Sleep -Milliseconds 100 }
        Write-Output 'complete'
    "#,
    );
    let reply = wait_reply(&mut host).remove(0);
    assert_eq!(reply["data"]["exitCode"], 0, "{reply}");
    assert_eq!(reply["data"]["stdout"].as_str().unwrap().trim(), "complete");
    assert_eq!(reply["data"]["stderr"], "");
    assert!(!stopped(pid));
    drop(host);
    wait_until(|| stopped(pid));
}

#[test]
fn revocation_and_cancellation_release_only_their_own_jobs() {
    let _slots = TEST_SLOTS.lock().unwrap();
    let fixture = Fixture::new();
    let other = Fixture::new();
    let mut host = CommandHost::new(Default::default());
    let first = launch(&mut host, &fixture, "first");
    let second = launch(&mut host, &other, "second");
    let mut record = state::read(&fixture.root, &fixture.id).unwrap().unwrap();
    record.token = "rotated-token".into();
    state::save(&fixture.root, &record).unwrap();
    host.last_cleanup = Instant::now() - BACKGROUND_CHECK_INTERVAL;
    assert!(host.responses().is_empty());
    wait_until(|| stopped(first));
    assert!(!stopped(second));
    host.cancel("second");
    wait_until(|| stopped(second));
    assert!(host.background.is_empty());
}

#[test]
fn cancellation_before_delivery_does_not_publish_a_running_job() {
    let _slots = TEST_SLOTS.lock().unwrap();
    let fixture = Fixture::new();
    let mut host = CommandHost::new(Default::default());
    submit(&mut host, &fixture, "preview", LAUNCH);
    let pid = fs::read_to_string(fixture.root.join("child.pid")).unwrap();
    let pid = sysinfo::Pid::from_u32(pid.trim().parse().unwrap());
    assert!(!stopped(pid));
    host.cancel("preview");
    let reply = wait_reply(&mut host).remove(0);
    assert_eq!(reply["error"], RemoteError::Cancelled.to_string());
    assert!(host.background.is_empty());
    wait_until(|| stopped(pid));
}

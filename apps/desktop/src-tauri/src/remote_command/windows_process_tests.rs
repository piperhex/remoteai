use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{
    io::{Read, Write},
    net::{Ipv4Addr, TcpStream},
};

// Serve one request and self-expire even if the test fails before connecting.
const PREVIEW: &str = r#"
$ErrorActionPreference = 'Stop'
$server = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
$server.Start()
$server.LocalEndpoint.Port | Set-Content -LiteralPath port -Encoding Ascii
$accept = $server.AcceptTcpClientAsync()
if ($accept.Wait(20000)) {
    $stream = $accept.Result.GetStream()
    $stream.ReadTimeout = 5000
    $reader = [IO.StreamReader]::new($stream)
    while ($reader.ReadLine()) {}
    $response = [Text.Encoding]::ASCII.GetBytes("HTTP/1.0 200 OK`r`nContent-Length: 2`r`n`r`nOK")
    $stream.Write($response, 0, $response.Length)
    $stream.Close()
}
$server.Stop()
"#;

fn launch(directory: &tempfile::TempDir, child: &str, tail: &str) -> CommandRequest {
    let encoded = STANDARD.encode(
        child
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect::<Vec<_>>(),
    );
    let mut request = request(
        &format!(
            r#"
            $ErrorActionPreference = 'Stop'
            $p = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') `
                -ArgumentList '-NoProfile -NonInteractive -EncodedCommand {encoded}' `
                -WindowStyle Hidden -RedirectStandardOutput out.log -RedirectStandardError err.log -PassThru
            $p.Id | Set-Content -LiteralPath child.pid -Encoding Ascii
            Write-Output $p.Id
            {tail}
            "#
        ),
        "",
    );
    request.cwd = Some(directory.path().to_string_lossy().into_owned());
    request.timeout_seconds = SHELL_STARTUP_BUDGET.as_secs();
    request
}

#[tokio::test]
async fn successful_command_leaves_redirected_preview_reachable_after_return() {
    let directory = tempfile::tempdir().unwrap();
    let mut request = launch(
        &directory,
        PREVIEW,
        r#"
        while (!(Test-Path -LiteralPath port)) {
            if ($p.HasExited) { exit 1 }
            Start-Sleep -Milliseconds 50
        }
        [Console]::Error.WriteLine('ready')
        "#,
    );
    request.timeout_seconds *= 2; // Both PowerShell instances need time to start on cold CI.
    let run = execute(request, || true).await.unwrap();
    assert!(run.background.as_ref().unwrap().active());
    let result = run.output;
    assert_eq!(result.exit_code, Some(0), "{result:?}");
    assert_eq!(result.stderr.trim(), "ready");
    assert!(!result.timed_out && !result.truncated);
    let port = std::fs::read_to_string(directory.path().join("port")).unwrap();
    let address = (Ipv4Addr::LOCALHOST, port.trim().parse::<u16>().unwrap()).into();
    let mut connection = TcpStream::connect_timeout(&address, CLEANUP_BUDGET).unwrap();
    connection.set_read_timeout(Some(CLEANUP_BUDGET)).unwrap();
    connection.write_all(b"GET / HTTP/1.0\r\n\r\n").unwrap();
    let mut response = String::new();
    connection.read_to_string(&mut response).unwrap();
    assert!(response.starts_with("HTTP/1.0 200 OK"));
    assert!(response.ends_with("\r\n\r\nOK"));
    assert_exited(&result.stdout).await;
}

async fn assert_exited(pid: &str) {
    let pid = sysinfo::Pid::from_u32(pid.trim().parse().expect("missing child PID"));
    let mut system = sysinfo::System::new();
    let started = Instant::now();
    loop {
        system.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[pid]), true);
        if system.process(pid).is_none() {
            return;
        }
        assert!(
            started.elapsed() < CLEANUP_BUDGET,
            "child {pid} still running"
        );
        tokio::time::sleep(POLL_INTERVAL).await;
    }
}

const SLEEP: &str = "Start-Sleep -Seconds 30";

#[tokio::test]
async fn timeout_also_terminates_shell_descendants() {
    let directory = tempfile::tempdir().unwrap();
    let result = execute(launch(&directory, SLEEP, SLEEP), || true)
        .await
        .unwrap()
        .output;
    assert!(result.timed_out);
    assert_exited(&result.stdout).await;
}

#[tokio::test]
async fn failure_terminates_shell_descendants() {
    let directory = tempfile::tempdir().unwrap();
    let result = execute(launch(&directory, SLEEP, "exit 7"), || true)
        .await
        .unwrap()
        .output;
    assert_eq!(result.exit_code, Some(7));
    assert_exited(&result.stdout).await;
}

#[tokio::test]
async fn successful_fixed_check_still_terminates_shell_descendants() {
    let directory = tempfile::tempdir().unwrap();
    let result = execute_check(launch(&directory, SLEEP, "exit 0"))
        .await
        .unwrap();
    assert_eq!(result.exit_code, Some(0));
    assert_exited(&result.stdout).await;
}

#[tokio::test]
async fn revocation_terminates_shell_descendants() {
    let directory = tempfile::tempdir().unwrap();
    let marker = directory.path().join("child.pid");
    let result = execute(launch(&directory, SLEEP, SLEEP), || {
        !std::fs::read_to_string(&marker).is_ok_and(|pid| pid.trim().parse::<u32>().is_ok())
    })
    .await;
    assert!(matches!(result, Err(RemoteError::Cancelled)));
    assert_exited(&std::fs::read_to_string(marker).unwrap()).await;
}

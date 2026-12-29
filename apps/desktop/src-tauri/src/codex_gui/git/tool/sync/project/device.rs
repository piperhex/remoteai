//! GCM writes its OAuth device code to the controlling terminal, bypassing
//! stderr. Give it an isolated terminal with no history, log or UI attachment.
use super::{GitError, Job, Phase, Result, TIMEOUT};
use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use std::{
    io::{Read, Write},
    sync::mpsc::{self, RecvTimeoutError},
    time::{Duration, Instant},
};
use zeroize::Zeroizing;

const DEVICE_ERROR: GitError = GitError::Sync("client.gitProject.deviceError");
const MAX_LOGIN: Duration = Duration::from_secs(15 * 60);
const MAX_OUTPUT: usize = 64 * 1024;
type TerminalOutput = mpsc::Receiver<Zeroizing<Vec<u8>>>;

fn command(dir: &std::path::Path) -> CommandBuilder {
    let mut git = CommandBuilder::new("git");
    git.args(["credential-manager", "get"]);
    git.cwd(dir);
    // GCM owns the OAuth application. No global Git configuration or account changes.
    for (name, value) in [
        ("GCM_INTERACTIVE", "true"),
        ("GCM_GUI_PROMPT", "false"),
        ("GIT_TERMINAL_PROMPT", "1"),
        ("GCM_GITHUB_AUTHMODES", "device"),
        ("GCM_CREDENTIAL_STORE", "none"),
        ("GCM_PROVIDER", "github"),
        ("GCM_TRACE", "false"),
        ("GCM_TRACE_SECRETS", "false"),
        ("GIT_TRACE", "0"),
    ] {
        git.env(name, value);
    }
    for name in ["GIT_DIR", "GIT_WORK_TREE", "GIT_ASKPASS", "SSH_ASKPASS"] {
        git.env_remove(name);
    }
    git
}

fn code(text: &str) -> Option<String> {
    let (_, prompt) = text.split_once("github.com/login/device")?;
    prompt
        .split(|c: char| !c.is_ascii_alphanumeric() && c != '-')
        .find(|word| {
            word.len() == 9
                && word.as_bytes()[4] == b'-'
                && word
                    .bytes()
                    .enumerate()
                    .all(|(i, b)| i == 4 || b.is_ascii_uppercase() || b.is_ascii_digit())
        })
        .map(str::to_owned)
}

fn parse(raw: &[u8]) -> Zeroizing<String> {
    let mut text = Zeroizing::new(String::new());
    let mut escape = false;
    for &byte in raw {
        if byte == 27 {
            escape = true;
            continue;
        }
        if escape {
            if byte.is_ascii_alphabetic() {
                escape = false;
            }
        } else if byte.is_ascii() {
            text.push(byte as char);
        }
    }
    text
}

fn receive(rx: TerminalOutput, job: &Job) -> Result<Zeroizing<String>> {
    let start = Instant::now();
    let mut buffer = Zeroizing::new(Vec::new());
    let mut displayed = false;
    while start.elapsed() < MAX_LOGIN {
        job.check()?;
        match rx.recv_timeout(Duration::from_millis(150)) {
            Ok(chunk) => buffer.extend_from_slice(&chunk),
            Err(RecvTimeoutError::Timeout) => continue,
            Err(RecvTimeoutError::Disconnected) => return Err(DEVICE_ERROR),
        }
        if buffer.len() > MAX_OUTPUT {
            return Err(DEVICE_ERROR);
        }
        let text = parse(&buffer);
        if !displayed {
            if let Some(code) = code(&text) {
                job.progress(Phase::Starting, None, Some(code));
                displayed = true;
            }
        }
        if let Some((_, tail)) = text.split_once("password=") {
            if let Some((token, _)) = tail.split_once(['\r', '\n']) {
                if token.is_empty() {
                    return Err(DEVICE_ERROR);
                }
                return Ok(Zeroizing::new(token.to_owned()));
            }
        }
        if text.contains("fatal:") {
            return Err(DEVICE_ERROR);
        }
    }
    Err(TIMEOUT)
}

fn request(mut writer: impl Write, rx: TerminalOutput, job: &Job) -> Result<Zeroizing<String>> {
    #[cfg(windows)]
    {
        // ConPTY asks its terminal for the initial cursor position. Credential input sent
        // before the response can be consumed as part of that handshake.
        let mut opening = Vec::new();
        while let Ok(chunk) = rx.recv_timeout(Duration::from_secs(1)) {
            opening.extend_from_slice(&chunk);
            if opening.windows(4).any(|item| item == b"\x1b[6n") {
                writer.write_all(b"\x1b[1;1R").map_err(|_| DEVICE_ERROR)?;
                break;
            }
            if opening.len() >= 4 {
                break;
            }
        }
    }
    job.check()?;
    writer
        .write_all(b"protocol=https\rhost=github.com\r\r")
        .and_then(|_| writer.flush())
        .map_err(|_| DEVICE_ERROR)?;
    receive(rx, job)
}

pub(super) fn github_device(job: &Job) -> Result<Zeroizing<String>> {
    let dir = tempfile::tempdir().map_err(|_| DEVICE_ERROR)?;
    let pair = native_pty_system()
        .openpty(PtySize {
            rows: 25,
            cols: 512,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|_| DEVICE_ERROR)?;
    let mut reader = pair.master.try_clone_reader().map_err(|_| DEVICE_ERROR)?;
    let writer = pair.master.take_writer().map_err(|_| DEVICE_ERROR)?;
    let mut child = pair
        .slave
        .spawn_command(command(dir.path()))
        .map_err(|_| DEVICE_ERROR)?;
    drop(pair.slave);
    let (tx, rx) = mpsc::channel();
    // ConPTY must drain until the last handle closes, including on cancellation.
    let _reader = std::thread::spawn(move || {
        let mut buf = Zeroizing::new([0; 4096]);
        let mut sent = 0;
        while let Ok(size) = reader.read(&mut *buf) {
            if size == 0 {
                break;
            }
            if sent <= MAX_OUTPUT {
                sent += size;
                if tx.send(Zeroizing::new(buf[..size].to_vec())).is_err() {
                    break;
                }
            }
        }
    });
    let result = request(writer, rx, job);
    if child.try_wait().ok().flatten().is_none() {
        // It can exit between the nonblocking check and the kill.
        let _ = child.kill();
    }
    drop(pair.master);
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{atomic::Ordering, Arc};
    #[test]
    fn terminal_output_is_filtered_and_split_codes_survive() {
        let (tx, rx) = mpsc::channel();
        tx.send(Zeroizing::new(
            b"https://github.com/login/device\r\n\x1b[2KABCD-".to_vec(),
        ))
        .unwrap();
        tx.send(Zeroizing::new(
            b"EFGH\r\nusername=user\r\npassword=sample\r\n".to_vec(),
        ))
        .unwrap();
        let job = Job::default();
        assert_eq!(*receive(rx, &job).unwrap(), "sample");
        let json = serde_json::to_string(&job.updated.lock().unwrap().1).unwrap();
        assert!(json.contains("ABCD-EFGH") && !json.contains("sample"));
    }

    #[test]
    #[ignore = "requires Git Credential Manager and a network connection, never completes authorization"]
    fn device_code_without_logging_in() {
        let job = Arc::new(Job::default());
        let worker = job.clone();
        let thread = std::thread::spawn(move || github_device(&worker).is_err());
        let started = Instant::now();
        let mut displayed = false;
        while !thread.is_finished() && started.elapsed() < Duration::from_secs(55) {
            if matches!(
                &job.updated.lock().unwrap().1,
                super::super::Reply::Running { code: Some(_), .. }
            ) {
                displayed = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(150));
        }
        job.cancelled.store(true, Ordering::Release);
        assert!(thread.join().unwrap());
        assert!(displayed);
    }
}

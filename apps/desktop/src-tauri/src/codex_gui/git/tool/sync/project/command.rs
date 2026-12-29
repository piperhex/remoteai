//! One cancellable process tree per operation. Only fixed phases, percentages,
//! device codes and host-key fingerprints cross the boundary, never raw stderr.
use super::{ssh, GitError, Job, Phase, Reply, Result, AUTH, CANCELLED, TIMEOUT};
use crate::remote_command::{spawn_child, stop_child};
use std::{
    process::{Command, Stdio},
    time::Duration,
};
use tokio::{io::AsyncReadExt, process::ChildStderr, time::sleep};

const MAX_LINE: usize = 2048;
const MAX_TRANSFER: Duration = Duration::from_secs(60 * 60);

#[derive(Default)]
struct Messages {
    trust: Option<String>,
    denied: bool,
    host_changed: bool,
}

fn progress(line: &str) -> Option<(Phase, u8)> {
    let (name, value) = line.trim().split_once(':')?;
    let phase = match name {
        "Receiving objects" => Phase::Receiving,
        "Resolving deltas" => Phase::Resolving,
        "Checking out files" | "Updating files" => Phase::Checkout,
        _ => return None,
    };
    let percent = value.split_once('%')?.0.trim().parse::<u8>().ok()?;
    (percent <= 100).then_some((phase, percent))
}

impl Messages {
    fn read(&mut self, line: &str, job: &Job) {
        if let Some((phase, percent)) = progress(line) {
            job.progress(phase, Some(percent), None);
            return;
        }
        if let Some(key) = ssh::challenge(line) {
            self.trust = Some(key.to_owned());
        }
        let lower = line.to_ascii_lowercase();
        self.host_changed |= lower.contains("remote host identification has changed")
            || lower.contains("host key verification failed");
        self.denied |= [
            "authentication failed",
            "could not read username",
            "could not read password",
            "unable to get password from user",
            "permission denied",
            "terminal prompts disabled",
            "repository not found",
            "access denied",
            "error: 401",
            "error: 403",
            "invalid username",
            "invalid password",
            "invalid credentials",
            "could not read from remote repository",
            "incorrect passphrase",
            "invalid format",
        ]
        .iter()
        .any(|item| lower.contains(item));
    }
}

async fn messages(mut stderr: ChildStderr, job: &Job) -> Result<Messages> {
    let mut outcome = Messages::default();
    let mut buffer = [0; 4096];
    let mut line = Vec::new();
    loop {
        let read = stderr
            .read(&mut buffer)
            .await
            .map_err(|_| GitError::Operation)?;
        if read == 0 {
            break;
        }
        for &byte in &buffer[..read] {
            if byte == b'\n' || byte == b'\r' {
                outcome.read(&String::from_utf8_lossy(&line), job);
                line.clear();
            } else if line.len() < MAX_LINE {
                line.push(byte);
            }
        }
    }
    outcome.read(&String::from_utf8_lossy(&line), job);
    Ok(outcome)
}

struct Outcome {
    success: bool,
    errors: Messages,
}

async fn run(command: Command, job: &Job) -> Result<Outcome> {
    job.check()?;
    let mut command = tokio::process::Command::from(command);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.as_std_mut().process_group(0);
    }
    command
        .kill_on_drop(true)
        .stderr(Stdio::piped())
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stdout(Stdio::null());
    let mut child = spawn_child(&mut command)
        .await
        .map_err(|_| GitError::Unavailable)?;
    let pid = child.id().ok_or(GitError::Unavailable)?;
    let stderr = child.stderr.take().ok_or(GitError::Operation)?;
    let result = tokio::select! {
        result = async {
            let (status, errors) = tokio::try_join!(
                async { child.wait().await.map_err(|_| GitError::Operation) },
                messages(stderr, job),
            )?;
            Ok(Outcome { success: status.success(), errors })
        } => return result,
        () = sleep(MAX_TRANSFER) => TIMEOUT,
        () = cancelled(job) => CANCELLED,
    };
    stop_child(&mut child, pid).await;
    Err(result)
}

async fn cancelled(job: &Job) {
    while job.check().is_ok() {
        sleep(Duration::from_millis(150)).await;
    }
}

pub(super) fn transfer(git: Command, job: &Job) -> Result<Option<Reply>> {
    let result = tauri::async_runtime::block_on(run(git, job))?;
    if result.success {
        return Ok(None);
    }
    if let Some(fingerprint) = result.errors.trust {
        return Ok(Some(Reply::Trust { fingerprint }));
    }
    if result.errors.host_changed {
        return Err(GitError::Sync("client.gitProject.hostChanged"));
    }
    if result.errors.denied {
        return Err(AUTH);
    }
    Err(GitError::Sync("client.gitProject.connectFailed"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stderr_only_emits_allowlisted_progress() {
        assert_eq!(progress("Receiving objects:  42% (23/55)").unwrap().1, 42);
        assert!(progress("remote: token: 93%").is_none());
        assert!(progress("Updating files: 129%").is_none());
        let mut messages = Messages::default();
        let job = Job::default();
        messages.read(
            "fatal: Authentication failed for https://secret@host/repo",
            &job,
        );
        assert!(messages.denied);
        assert!(!serde_json::to_string(&job.updated.lock().unwrap().1)
            .unwrap()
            .contains("secret"));
        let mut disabled_prompts = Messages::default();
        disabled_prompts.read("fatal: unable to get password from user", &job);
        assert!(disabled_prompts.denied);
    }
}

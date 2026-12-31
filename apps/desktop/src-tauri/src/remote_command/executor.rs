#[path = "executor_capture.rs"]
mod capture;

use super::{
    platform,
    protocol::{CommandOutput, CommandRequest},
    RemoteError, Result,
};
use std::{
    path::PathBuf,
    time::{Duration, Instant},
};
use tokio_util::task::AbortOnDropHandle;

const POLL_INTERVAL: Duration = Duration::from_millis(100);

enum CommandKind {
    Remote,
    ProjectCheck,
}

/// Only the output crosses the wire. Dropping the local owner closes the job and both readers.
pub(super) struct Execution {
    pub(super) output: CommandOutput,
    pub(super) background: Option<Background>,
}

impl Execution {
    fn complete(
        status: Option<std::process::ExitStatus>,
        (stdout, stderr): (capture::Captured, capture::Captured),
        tree: Option<platform::ProcessTree>,
        started: Instant,
    ) -> Self {
        Self {
            output: CommandOutput {
                stdout: stdout.text,
                stderr: stderr.text,
                exit_code: status.and_then(|status| status.code()),
                timed_out: status.is_none(),
                truncated: stdout.truncated || stderr.truncated,
                duration_ms: started.elapsed().as_millis() as u64,
            },
            background: tree.map(|tree| Background {
                tree,
                _readers: [stdout.reader, stderr.reader],
            }),
        }
    }
}

pub(super) struct Background {
    tree: platform::ProcessTree,
    _readers: [Option<AbortOnDropHandle<()>>; 2],
}

impl Background {
    pub(super) fn active(&self) -> bool {
        self.tree.has_background_processes().unwrap_or(false)
    }
}

fn working_directory(request: &CommandRequest) -> Result<PathBuf> {
    let path = request
        .cwd
        .as_ref()
        .map(PathBuf::from)
        .or_else(dirs::home_dir)
        .ok_or(RemoteError::Execution)?;
    if !path.is_absolute() {
        return Err(RemoteError::InvalidRequest);
    }
    let path = path.canonicalize().map_err(|_| RemoteError::Execution)?;
    if !path.is_dir() {
        return Err(RemoteError::InvalidRequest);
    }
    Ok(path)
}

/// Cancellation is checked on a worker; neither shell execution nor pipe draining blocks the UI.
pub(super) async fn execute(
    request: CommandRequest,
    allowed: impl Fn() -> bool,
) -> Result<Execution> {
    request.validate()?;
    run(request, allowed, CommandKind::Remote).await
}

/// Fixed build and test actions have their own timeout and must always clean up Windows workers.
pub(super) async fn execute_check(request: CommandRequest) -> Result<CommandOutput> {
    Ok(run(request, || true, CommandKind::ProjectCheck)
        .await?
        .output)
}

async fn run(
    request: CommandRequest,
    allowed: impl Fn() -> bool,
    kind: CommandKind,
) -> Result<Execution> {
    let cwd = working_directory(&request)?;
    if !allowed() {
        return Err(RemoteError::Cancelled);
    }
    let mut command = platform::command(&request.shell, &request.command)?;
    command.current_dir(cwd);
    let started = Instant::now();
    let mut child = platform::spawn(&mut command)
        .await
        .map_err(|_| RemoteError::Execution)?;
    let tree = platform::track(&child)?;
    let pid = child.id().ok_or(RemoteError::Execution)?;
    let output = capture::Pipes::start(&mut child)?;
    let result = wait(&mut child, &request, &allowed).await;
    // Drop the armed job immediately on failure. On success keep it armed through the final
    // reads and authorization check so a cancelled or incomplete command cannot leave children.
    let keep = matches!(kind, CommandKind::Remote)
        && matches!(result, Ok(Some(status)) if status.success())
        && tree.has_background_processes()?;
    let background = keep.then_some(tree);
    if !matches!(result, Ok(Some(_))) {
        platform::stop(&mut child, pid).await;
    }
    let captured = output.finish().await;
    if captured.is_err() {
        platform::stop(&mut child, pid).await;
    }
    let status = result?;
    let captured = captured?;
    if background.is_some() && !allowed() {
        return Err(RemoteError::Cancelled);
    }
    Ok(Execution::complete(status, captured, background, started))
}

async fn wait(
    child: &mut tokio::process::Child,
    request: &CommandRequest,
    allowed: impl Fn() -> bool,
) -> Result<Option<std::process::ExitStatus>> {
    let deadline = Instant::now() + Duration::from_secs(request.timeout_seconds);
    loop {
        if !allowed() {
            return Err(RemoteError::Cancelled);
        }
        if let Some(status) = child.try_wait().map_err(|_| RemoteError::Execution)? {
            return Ok(Some(status));
        }
        if Instant::now() >= deadline {
            return Ok(None);
        }
        tokio::time::sleep(POLL_INTERVAL).await;
    }
}

#[cfg(test)]
#[path = "executor_tests.rs"]
mod tests;

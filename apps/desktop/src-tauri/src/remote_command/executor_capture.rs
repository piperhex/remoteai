//! Bound each stream independently and never leave a reader waiting on a background process.
use super::{super::protocol::MAX_OUTPUT_BYTES, RemoteError, Result};
use std::time::Duration;
use tokio::{
    io::{AsyncRead, AsyncReadExt},
    process::Child,
};
use tokio_util::{sync::CancellationToken, task::AbortOnDropHandle};

const DRAIN_TIMEOUT: Duration = Duration::from_secs(2);

pub(super) struct Captured {
    pub(super) text: String,
    pub(super) truncated: bool,
    pub(super) reader: Option<AbortOnDropHandle<()>>,
}

pub(super) struct Pipes {
    stdout: AbortOnDropHandle<Result<Captured>>,
    stderr: AbortOnDropHandle<Result<Captured>>,
    shell_done: CancellationToken,
}

impl Pipes {
    pub(super) fn start(child: &mut Child) -> Result<Self> {
        let stdout = child.stdout.take().ok_or(RemoteError::Execution)?;
        let stderr = child.stderr.take().ok_or(RemoteError::Execution)?;
        let shell_done = CancellationToken::new();
        Ok(Self {
            stdout: AbortOnDropHandle::new(tokio::spawn(capture(stdout, shell_done.clone()))),
            stderr: AbortOnDropHandle::new(tokio::spawn(capture(stderr, shell_done.clone()))),
            shell_done,
        })
    }

    pub(super) async fn finish(self) -> Result<(Captured, Captured)> {
        self.shell_done.cancel();
        tokio::time::timeout(DRAIN_TIMEOUT, async {
            let stdout = self.stdout.await.map_err(|_| RemoteError::Execution)??;
            let stderr = self.stderr.await.map_err(|_| RemoteError::Execution)??;
            Ok((stdout, stderr))
        })
        .await
        .map_err(|_| RemoteError::Execution)?
    }
}

#[derive(Default)]
struct Output {
    bytes: Vec<u8>,
    truncated: bool,
}

impl Output {
    async fn drain(&mut self, mut stream: impl AsyncRead + Unpin) -> Result<()> {
        let mut buffer = [0; 4096];
        loop {
            let count = stream
                .read(&mut buffer)
                .await
                .map_err(|_| RemoteError::Execution)?;
            if count == 0 {
                return Ok(());
            }
            let keep = count.min(MAX_OUTPUT_BYTES.saturating_sub(self.bytes.len()));
            self.bytes.extend_from_slice(&buffer[..keep]);
            self.truncated |= count > keep;
        }
    }

    fn finish(self) -> Captured {
        Captured {
            text: String::from_utf8_lossy(&self.bytes).into_owned(),
            truncated: self.truncated,
            reader: None,
        }
    }
}

#[cfg(not(windows))]
async fn capture(stream: impl AsyncRead + Unpin, _: CancellationToken) -> Result<Captured> {
    let mut output = Output::default();
    output.drain(stream).await?;
    Ok(output.finish())
}

#[cfg(windows)]
#[path = "windows_pipe.rs"]
mod windows_pipe;
#[cfg(windows)]
use windows_pipe::capture;

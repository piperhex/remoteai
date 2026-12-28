//! PowerShell can pass copies of our pipe handles to Start-Process even with log redirection.
//! Tokio uses blocking reads for these handles. Aborting a task cannot interrupt an empty read.
use super::{Captured, Output, RemoteError, Result};
use std::{io, os::windows::io::AsRawHandle, ptr, time::Duration};
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio_util::{sync::CancellationToken, task::AbortOnDropHandle};
use windows_sys::Win32::System::Pipes::PeekNamedPipe;

const IDLE_INTERVAL: Duration = Duration::from_millis(10);
const BACKGROUND_IDLE: Duration = Duration::from_millis(200);

pub(super) async fn capture(
    mut stream: impl AsyncRead + AsRawHandle + Unpin + Send + 'static,
    shell_done: CancellationToken,
) -> Result<Captured> {
    let mut output = Output::default();
    loop {
        // Take a final snapshot *after* observing exit, even if descendants keep writing.
        let last = shell_done.is_cancelled();
        let Some(count) = available(&stream)? else {
            break;
        };
        if count > 0 {
            output.drain((&mut stream).take(u64::from(count))).await?;
        }
        if last {
            let mut captured = output.finish();
            captured.reader = Some(AbortOnDropHandle::new(tokio::spawn(discard(stream))));
            return Ok(captured);
        }
        if count == 0 {
            tokio::time::sleep(IDLE_INTERVAL).await;
        }
    }
    Ok(output.finish())
}

// Keep inherited stdout/stderr writable for services that log each request. Never retain
// those later logs, and never strand a blocking reader if the owning connection goes away.
async fn discard(mut stream: impl AsyncRead + AsRawHandle + Unpin) {
    while let Ok(Some(count)) = available(&stream) {
        if count == 0 {
            tokio::time::sleep(BACKGROUND_IDLE).await;
            continue;
        }
        let mut bytes = (&mut stream).take(u64::from(count));
        if tokio::io::copy(&mut bytes, &mut tokio::io::sink())
            .await
            .is_err()
        {
            break;
        }
    }
}

fn available(stream: &impl AsRawHandle) -> Result<Option<u32>> {
    let mut bytes = 0;
    // SAFETY: this task exclusively owns the pipe reader and has no pending reads. The handle
    // and count pointer are valid for this call, which requests no data buffer.
    let ready = unsafe {
        PeekNamedPipe(
            stream.as_raw_handle(),
            ptr::null_mut(),
            0,
            ptr::null_mut(),
            &mut bytes,
            ptr::null_mut(),
        )
    };
    if ready != 0 {
        return Ok(Some(bytes));
    }
    if io::Error::last_os_error().kind() == io::ErrorKind::BrokenPipe {
        return Ok(None);
    }
    Err(RemoteError::Execution)
}

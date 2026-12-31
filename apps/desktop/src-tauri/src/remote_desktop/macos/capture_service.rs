//! Local opt-in only. Launch Services gives the recorder its own TCC identity.
//! No service listens between launches and no screen data goes to a named file.
use super::super::{DesktopError, Result};
use core_foundation::{
    base::TCFType,
    string::{CFString, CFStringRef},
};
use std::{
    ffi::{CStr, OsStr},
    io::{self, Read, Write},
    os::unix::{
        ffi::OsStrExt, fs::PermissionsExt, io::AsRawFd, net::UnixListener, net::UnixStream,
    },
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};

const LAUNCH_LIMIT: Duration = Duration::from_secs(5);
const REPLY_LIMIT: Duration = Duration::from_secs(2);
const EXECUTABLE: &str = "Contents/MacOS/desktop-video-macos";
const STATUS: u8 = 1;
const REQUEST: u8 = 2;

/// Keep the original desktop command and its five-word payload backwards compatible.
#[derive(Clone, Copy)]
#[repr(u8)]
pub(in crate::remote_desktop) enum Capture {
    Desktop = 3,
    TabletAvc = 4,
    TabletHevc = 5,
}

// A read-only preflight process can serve repeated input checks without launching per mouse event.
// A denied grant, reset, disconnect or host exit closes it. Recording uses a separate session socket.
static PREFLIGHT: Mutex<Option<UnixStream>> = Mutex::new(None);

pub(in crate::remote_desktop) fn selected() -> bool {
    static SELECTED: OnceLock<bool> = OnceLock::new();
    *SELECTED.get_or_init(|| {
        if !crate::computer_use::permissions::supported_macos() {
            return false;
        }
        extern "C" {
            fn CFPreferencesGetAppBooleanValue(
                key: CFStringRef,
                app: CFStringRef,
                valid: *mut u8,
            ) -> u8;
        }
        let key = CFString::new("IndependentScreenCapture");
        let app = CFString::new("dev.codex.switch");
        let mut valid = 0;
        // SAFETY: Both owned strings outlive the call and valid is a writable Boolean.
        let enabled = unsafe {
            CFPreferencesGetAppBooleanValue(
                key.as_concrete_TypeRef(),
                app.as_concrete_TypeRef(),
                &mut valid,
            )
        };
        valid != 0 && enabled != 0
    })
}

pub(in crate::remote_desktop) fn status() -> Result<bool> {
    let mut cached = PREFLIGHT.lock().map_err(|_| DesktopError::Platform)?;
    let mut channel = match cached.take() {
        Some(channel) => channel,
        None => connect()?,
    };
    let granted = response(&mut channel, STATUS)?;
    if granted {
        *cached = Some(channel);
    }
    Ok(granted)
}

pub(in crate::remote_desktop) fn request() -> Result<()> {
    *PREFLIGHT.lock().map_err(|_| DesktopError::Platform)? = None;
    if response(&mut connect()?, REQUEST)? {
        return Ok(());
    }
    Err(DesktopError::ScreenPermission)
}

pub(in crate::remote_desktop) fn start(options: [u32; 5], capture: Capture) -> Result<UnixStream> {
    let mut channel = connect()?;
    if !response(&mut channel, capture as u8)? {
        return Err(DesktopError::ScreenPermission);
    }
    for value in options {
        channel
            .write_all(&value.to_le_bytes())
            .map_err(|_| DesktopError::EncoderStart)?;
    }
    channel
        .set_nonblocking(true)
        .map_err(|_| DesktopError::EncoderStart)?;
    Ok(channel)
}

fn response(channel: &mut UnixStream, command: u8) -> Result<bool> {
    let mut reply = [0];
    channel
        .write_all(&[command])
        .and_then(|()| channel.read_exact(&mut reply))
        .map_err(|_| DesktopError::EncoderStart)?;
    match reply[0] {
        0 => Ok(false),
        1 => Ok(true),
        _ => Err(DesktopError::EncoderStart),
    }
}

fn connect() -> Result<UnixStream> {
    launch().map_err(|_| DesktopError::EncoderStart)
}

fn launch() -> io::Result<UnixStream> {
    let app = super::capture_install::application()?;
    let executable = app.join(EXECUTABLE).canonicalize()?;
    let dir = tempfile::Builder::new()
        .prefix("remoteai-capture-")
        .permissions(std::fs::Permissions::from_mode(0o700))
        .tempdir_in("/tmp")?;
    let socket = dir.path().join("host");
    let listener = UnixListener::bind(&socket)?;
    listener.set_nonblocking(true)?;

    let mut launch = Command::new("/usr/bin/open")
        .args(["-n", "-g"])
        .arg(app)
        .args(["--args", "--connect"])
        .arg(&socket)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    let deadline = Instant::now() + LAUNCH_LIMIT;
    while Instant::now() < deadline {
        if let Some(status) = launch.try_wait()? {
            if !status.success() {
                return Err(io::ErrorKind::ConnectionRefused.into());
            }
            return accept(&listener, &executable, deadline);
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    // Only terminate our own open(1) process. Dropping the socket stops a late recorder.
    if let Err(error) = launch.kill() {
        eprintln!("capture launcher cleanup: {error}");
    }
    launch.wait()?;
    Err(io::ErrorKind::TimedOut.into())
}

fn accept(listener: &UnixListener, executable: &Path, deadline: Instant) -> io::Result<UnixStream> {
    while Instant::now() < deadline {
        match listener.accept() {
            Ok((socket, _)) => {
                if peer_executable(&socket)? != executable {
                    return Err(io::ErrorKind::PermissionDenied.into());
                }
                socket.set_read_timeout(Some(REPLY_LIMIT))?;
                socket.set_write_timeout(Some(REPLY_LIMIT))?;
                return Ok(socket);
            }
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(error) => return Err(error),
        }
    }
    Err(io::ErrorKind::TimedOut.into())
}

fn peer_executable(socket: &UnixStream) -> io::Result<PathBuf> {
    let mut pid: libc::pid_t = 0;
    let mut size = std::mem::size_of_val(&pid) as libc::socklen_t;
    // SAFETY: The socket is live. Both buffers have the exact size expected by LOCAL_PEERPID.
    let result = unsafe {
        libc::getsockopt(
            socket.as_raw_fd(),
            libc::SOL_LOCAL,
            libc::LOCAL_PEERPID,
            std::ptr::from_mut(&mut pid).cast(),
            &mut size,
        )
    };
    if result != 0 || pid <= 0 {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let mut bytes = [0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
    // SAFETY: proc_pidpath receives the actual capacity and writes only into this local buffer.
    let length = unsafe { libc::proc_pidpath(pid, bytes.as_mut_ptr().cast(), bytes.len() as u32) };
    if length <= 0 {
        return Err(io::Error::last_os_error());
    }
    let path = CStr::from_bytes_until_nul(&bytes).map_err(|_| io::ErrorKind::InvalidData)?;
    Path::new(OsStr::from_bytes(path.to_bytes())).canonicalize()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identifies_the_process_at_the_other_end_of_a_local_connection() {
        let (client, _peer) = UnixStream::pair().unwrap();
        assert_eq!(
            peer_executable(&client).unwrap(),
            std::env::current_exe().unwrap().canonicalize().unwrap()
        );
    }

    #[test]
    fn grant_denial_and_a_transport_failure_are_distinct() {
        for reply in [0, 1, 2] {
            let (mut host, mut peer) = UnixStream::pair().unwrap();
            peer.write_all(&[reply]).unwrap();
            let result = response(&mut host, STATUS);
            match reply {
                0 => assert!(!result.unwrap()),
                1 => assert!(result.unwrap()),
                _ => assert!(matches!(result, Err(DesktopError::EncoderStart))),
            }
            let mut command = [0];
            peer.read_exact(&mut command).unwrap();
            assert_eq!(command, [STATUS]);
        }
    }
}

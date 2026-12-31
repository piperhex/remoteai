//! Opt-in display ownership. Dropping the pipe asks an independent guardian to lock and restore.
use super::{displays::DisplayInfo, monitors, DesktopError, Result};
use serde::{Deserialize, Serialize};
use std::{
    io::{BufRead, BufReader, Write},
    path::Path,
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        mpsc::{self, Receiver},
        Arc, Mutex,
    },
    time::Duration,
};

const RESPONSE_TIMEOUT: Duration = Duration::from_secs(15);

#[cfg(windows)]
mod screen_off;
#[cfg(windows)]
pub(super) use screen_off::{release_screen_off, sync as sync_screen_power};

#[derive(Clone, Copy, PartialEq, Eq)]
enum Mode {
    Privacy,
    Hidden,
    #[cfg(windows)]
    ScreenOff,
    Extend(super::extension::Mode),
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Snapshot {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub security: Option<super::security::Snapshot>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub resolutions: Vec<super::displays::Resolution>,
    pub displays: Vec<DisplayInfo>,
    pub display_id: String,
    pub privacy_screen: bool,
}

pub(super) struct Guardian {
    process: Arc<Mutex<GuardianProcess>>,
    original: String,
    mode: Mode,
}

struct GuardianProcess {
    child: Option<Child>,
    input: Option<ChildStdin>,
    replies: Receiver<String>,
    display: String,
    restored: bool,
}

impl Guardian {
    pub fn is_privacy(&self) -> bool {
        matches!(self.mode, Mode::Privacy | Mode::Hidden)
    }

    pub(super) fn extension(&self) -> Option<super::extension::Mode> {
        if let Mode::Extend(mode) = self.mode {
            Some(mode)
        } else {
            None
        }
    }

    pub(super) fn extend(
        runtime: &Path,
        mode: super::extension::Mode,
    ) -> Result<(Self, monitors::Monitor)> {
        let (guardian, id) = Self::prepare_mode(runtime, String::new(), Mode::Extend(mode))?;
        let display = find_display(&id)?;
        mode.check_display(&display.info)?;
        Ok((guardian, display))
    }

    fn prepare_mode(runtime: &Path, original: String, mode: Mode) -> Result<(Self, String)> {
        #[cfg(windows)]
        let process = if mode == Mode::ScreenOff {
            screen_off::shared_process(runtime)?
        } else {
            GuardianProcess::open(runtime, mode)?
        };
        #[cfg(not(windows))]
        let process = GuardianProcess::open(runtime, mode)?;
        let display = process
            .lock()
            .map_err(|_| DesktopError::Privacy)?
            .display
            .clone();
        Ok((
            Self {
                process,
                original,
                mode,
            },
            display,
        ))
    }

    pub fn send(&mut self, message: &str) -> Result<()> {
        self.process
            .lock()
            .map_err(|_| DesktopError::Privacy)?
            .send(message)
    }

    fn acknowledged(&mut self, message: &str) -> Result<()> {
        self.process
            .lock()
            .map_err(|_| DesktopError::Privacy)?
            .acknowledged(message)
    }
}

impl GuardianProcess {
    fn open(runtime: &Path, mode: Mode) -> Result<Arc<Mutex<Self>>> {
        let name = if cfg!(windows) {
            "desktop-privacy.exe"
        } else {
            "desktop-privacy"
        };
        let executable = runtime.parent().ok_or(DesktopError::Privacy)?.join(name);
        let mut command = Command::new(executable);
        if mode == Mode::Hidden {
            command.env("CSW_PRIVACY_START_HIDDEN", "1");
        }
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        if mode == Mode::ScreenOff {
            command.arg("--screen-off-capture").stderr(Stdio::inherit());
        }
        if let Mode::Extend(size) = mode {
            command.arg("--extend").args([
                size.width.to_string(),
                size.height.to_string(),
                size.fps.to_string(),
            ]);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            // The guardian must outlive a service worker's kill-on-close job.
            command.creation_flags(0x0800_0000 | 0x0100_0000);
        }
        let mut child = command.spawn().map_err(|_| DesktopError::Privacy)?;
        let input = child.stdin.take();
        let output = child.stdout.take().ok_or(DesktopError::Privacy)?;
        let (sender, replies) = mpsc::sync_channel(4);
        std::thread::spawn(move || {
            for line in BufReader::new(output).lines() {
                let Ok(line) = line else { break };
                if line.len() > 128 || sender.send(line).is_err() {
                    break;
                }
            }
        });
        let mut guardian = Self {
            child: Some(child),
            input,
            replies,
            display: String::new(),
            restored: false,
        };
        let display = guardian
            .replies
            .recv_timeout(Duration::from_secs(25))
            .map_err(|_| DesktopError::Privacy)?;
        if display.is_empty() || display.len() > 128 {
            return Err(DesktopError::Privacy);
        }
        if matches!(mode, Mode::Extend(_)) {
            match display.as_str() {
                "!busy" => return Err(DesktopError::Busy),
                "!mode" => return Err(DesktopError::Resolution),
                #[cfg(windows)]
                value if value.starts_with(r"\\.\DISPLAY") => {}
                #[cfg(target_os = "macos")]
                value
                    if value
                        .strip_prefix("macos:")
                        .and_then(|s| s.parse::<u32>().ok())
                        .is_some_and(|id| id != 0) => {}
                _ => return Err(DesktopError::Privacy),
            }
        }
        guardian.display = display;
        Ok(Arc::new(Mutex::new(guardian)))
    }

    pub fn send(&mut self, message: &str) -> Result<()> {
        if self.restored && message == "ping" {
            return Ok(());
        }
        writeln!(
            self.input.as_mut().ok_or(DesktopError::Privacy)?,
            "{message}"
        )
        .map_err(|_| DesktopError::Privacy)
    }

    fn acknowledged(&mut self, message: &str) -> Result<()> {
        if self.restored && message == "disable" {
            return Ok(());
        }
        self.send(message)?;
        match self.replies.recv_timeout(RESPONSE_TIMEOUT).as_deref() {
            Ok("ok") => {
                self.restored = message == "disable";
                Ok(())
            }
            _ => Err(DesktopError::Privacy),
        }
    }
}

impl Drop for GuardianProcess {
    fn drop(&mut self) {
        // EOF is fail-closed, including panic, permission revocation and parent process exit.
        self.input.take();
        // Reap without delaying session cleanup; never kill a guardian restoring the displays.
        if let Some(mut child) = self.child.take() {
            std::thread::spawn(move || {
                if let Err(error) = child.wait() {
                    eprintln!("privacy guardian status: {error}");
                }
            });
        }
    }
}

pub(super) fn prepare(id: &str, runtime: &Path) -> Result<()> {
    #[cfg(windows)]
    if crate::platform::screen_power::is_off() {
        return prepare_mode(id, runtime, Mode::Hidden);
    }
    prepare_mode(id, runtime, Mode::Privacy)
}

fn prepare_mode(id: &str, runtime: &Path, mode: Mode) -> Result<()> {
    let original = super::with_session(id, |session| {
        // Screen power is chosen by the device owner; a viewer can only observe that output.
        let privacy = matches!(mode, Mode::Privacy | Mode::Hidden);
        if privacy && !session.permissions.control {
            return Err(DesktopError::Denied);
        }
        if session.privacy.is_some() {
            return Err(DesktopError::Busy);
        }
        #[cfg(windows)]
        if privacy && !super::input_desktop::is_worker() {
            return Err(DesktopError::PrivacyService);
        }
        session.input.release()?;
        Ok(session.display.info.id.clone())
    })?;
    // Installation and arrival can wait; never hold the session lock during helper startup.
    let (guardian, display_id) = Guardian::prepare_mode(runtime, original, mode)?;
    let display = find_display(&display_id)?;
    super::with_session(id, |session| {
        session.privacy = Some(guardian);
        session.display = display;
        Ok(())
    })
}

/// Apply host-owned privacy before any capture or automatic unlock, never after viewer connection.
#[cfg(windows)]
pub(super) fn prepare_saved(id: &str, runtime: &Path) -> Result<Option<Snapshot>> {
    let enabled = super::with_lease(id, |session| {
        Ok(session.extension().is_none()
            && session.permissions.control
            && session.security.snapshot()?.privacy_screen == Some(true))
    })?;
    if !enabled {
        return Ok(None);
    }
    super::privacy_setup::prepare(runtime)?;
    prepare_mode(id, runtime, Mode::Hidden)?;
    let snapshot = commit(id)?;
    super::auto_unlock::connect_saved();
    Ok(Some(snapshot))
}

/// Clone the process handle to keep blocking display changes outside the global lease lock.
pub(super) fn extension_command(id: &str, rotate: bool) -> Result<DisplayInfo> {
    let (process, display_id, mut wanted) = super::with_lease(id, |session| {
        let guard = session.privacy.as_ref().ok_or(DesktopError::Denied)?;
        let mode = guard.extension().ok_or(DesktopError::Denied)?;
        Ok((
            Arc::clone(&guard.process),
            session.display.info.id.clone(),
            mode,
        ))
    })?;
    process
        .lock()
        .map_err(|_| DesktopError::Privacy)?
        .acknowledged(if rotate { "rotate" } else { "verify" })?;
    if rotate {
        std::mem::swap(&mut wanted.width, &mut wanted.height);
    }
    let display = find_display(&display_id)?;
    wanted.check_display(&display.info)?;
    super::with_session(id, |session| {
        let guard = session.privacy.as_mut().ok_or(DesktopError::Denied)?;
        if !Arc::ptr_eq(&process, &guard.process) {
            return Err(DesktopError::Expired);
        }
        guard.mode = Mode::Extend(wanted);
        session.display = display;
        Ok(session.display.info.clone())
    })
}

fn find_display(id: &str) -> Result<monitors::Monitor> {
    #[cfg(windows)]
    let _desktop = super::input_desktop::InputDesktop::enter()?;
    for _ in 0..50 {
        if let Some(display) = monitors::list()?
            .into_iter()
            .find(|display| display.info.id == id)
        {
            return Ok(display);
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    Err(DesktopError::Privacy)
}

pub(super) fn commit(id: &str) -> Result<Snapshot> {
    super::with_session(id, |session| {
        session
            .privacy
            .as_mut()
            .ok_or(DesktopError::Privacy)?
            .acknowledged("commit")?;
        session.display = find_display(&session.display.info.id)?;
        session.touched = std::time::Instant::now();
        snapshot(session)
    })
}

pub(super) fn disable(id: &str) -> Result<Snapshot> {
    super::with_session(id, |session| {
        session
            .permissions
            .control
            .then_some(())
            .ok_or(DesktopError::Denied)
    })?;
    restore_display(id, Guardian::is_privacy)?;
    super::with_session(id, |session| snapshot(session))
}

fn restore_display(id: &str, eligible: impl FnOnce(&Guardian) -> bool) -> Result<()> {
    let restore = super::with_session(id, |session| {
        let Some(guard) = session.privacy.as_ref().filter(|guard| eligible(guard)) else {
            return Ok(None);
        };
        session.input.release()?;
        Ok(Some((Arc::clone(&guard.process), guard.original.clone())))
    })?;
    let Some((process, original)) = restore else {
        return Ok(());
    };
    // DisplayConfig can take seconds. Other sessions must be able to renew their leases meanwhile.
    process
        .lock()
        .map_err(|_| DesktopError::Privacy)?
        .acknowledged("disable")?;
    super::with_session(id, |session| {
        if !session
            .privacy
            .as_ref()
            .is_some_and(|guard| Arc::ptr_eq(&process, &guard.process))
        {
            return Err(DesktopError::Expired);
        }
        session.display = monitors::select(&monitors::list()?, Some(&original))?;
        session.privacy = None;
        Ok(())
    })
}

pub(super) fn snapshot(session: &super::Session) -> Result<Snapshot> {
    Ok(Snapshot {
        #[cfg(windows)]
        security: Some(session.security.snapshot()?),
        #[cfg(not(windows))]
        security: None,
        #[cfg(windows)]
        resolutions: if session.permissions.control {
            super::resolutions::list(&session.display.info.id)
        } else {
            vec![]
        },
        #[cfg(not(windows))]
        resolutions: vec![],
        displays: monitors::list()?
            .into_iter()
            .map(|display| display.info)
            .collect(),
        display_id: session.display.info.id.clone(),
        privacy_screen: session.privacy.as_ref().is_some_and(Guardian::is_privacy),
    })
}

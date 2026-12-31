//! Both recording identities use the same framing. Only tablet peers can opt into HEVC.
use super::super::{macos::capture_service, monitors::Monitor, DesktopError, Result};
use super::{codec::VideoCodec, model::Profile, packets::Packets};
use capture_service::Capture;
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::UnixStream,
    process::{Child, ChildStdout, Command},
};

const START_TIMEOUT: Duration = Duration::from_secs(10);
const READ_BUFFER_BYTES: usize = 32 * 1024;
// EX_NOPERM from sysexits.h is returned only for a failed recording preflight.
const PERMISSION_EXIT: i32 = 77;

enum Transport {
    Host { child: Child, output: ChildStdout },
    Recorder(UnixStream),
    Closed,
}

enum Launch {
    Host(Capture),
    Recorder(Capture),
}

pub(super) struct Encoder {
    transport: Transport,
    packets: Packets,
    buffer: Box<[u8]>,
    profile: Profile,
    pub width: u32,
    pub height: u32,
    pub bitrate: u32,
}

impl Encoder {
    pub async fn open(path: &Path, profile: Profile, display: &Monitor) -> Result<(Self, Vec<u8>)> {
        if profile.codec != VideoCodec::H264 {
            return Err(DesktopError::UnsupportedCodec);
        }
        Self::open_capture(path, profile, display, Capture::Desktop).await
    }

    pub async fn open_tablet(
        path: &Path,
        profile: Profile,
        display: &Monitor,
    ) -> Result<(Self, Vec<u8>)> {
        let capture = match profile.codec {
            VideoCodec::H264 => Capture::TabletAvc,
            VideoCodec::H265 => Capture::TabletHevc,
        };
        Self::open_capture(path, profile, display, capture).await
    }

    async fn open_capture(
        path: &Path,
        profile: Profile,
        display: &Monitor,
        capture: Capture,
    ) -> Result<(Self, Vec<u8>)> {
        let display = display.clone();
        let display = tauri::async_runtime::spawn_blocking(move || display.refresh())
            .await
            .map_err(|_| DesktopError::Platform)??;
        tokio::time::timeout(
            START_TIMEOUT,
            Self::first_frame(path, profile, &display, capture),
        )
        .await
        .map_err(|_| DesktopError::EncoderTimeout)?
    }

    async fn first_frame(
        path: &Path,
        profile: Profile,
        display: &Monitor,
        capture: Capture,
    ) -> Result<(Self, Vec<u8>)> {
        let launch = if capture_service::selected() {
            Launch::Recorder(capture)
        } else {
            Launch::Host(capture)
        };
        let mut encoder = Self::spawn(path, profile, display, launch).await?;
        let first = encoder.next().await;
        match first {
            Ok(frame) => Ok((encoder, frame)),
            Err(error) => {
                encoder.stop().await;
                Err(match error {
                    DesktopError::ScreenPermission => DesktopError::ScreenPermission,
                    _ => DesktopError::EncoderFirstFrame,
                })
            }
        }
    }

    async fn spawn(
        path: &Path,
        profile: Profile,
        display: &Monitor,
        launch: Launch,
    ) -> Result<Self> {
        let width = profile.width.min(display.info.width) & !1;
        let height = ((u64::from(width) * u64::from(display.info.height)
            / u64::from(display.info.width)) as u32)
            & !1;
        if width == 0 || height == 0 {
            return Err(DesktopError::Platform);
        }
        let options = [display.handle, width, height, profile.fps, profile.bitrate];
        let transport = match launch {
            Launch::Host(capture) => Self::host(path, options, capture)?,
            Launch::Recorder(capture) => {
                let channel = tauri::async_runtime::spawn_blocking(move || {
                    capture_service::start(options, capture)
                })
                .await
                .map_err(|_| DesktopError::EncoderStart)??;
                Transport::Recorder(
                    UnixStream::from_std(channel).map_err(|_| DesktopError::EncoderStart)?,
                )
            }
        };
        Ok(Self {
            transport,
            packets: Packets::default(),
            buffer: vec![0; READ_BUFFER_BYTES].into_boxed_slice(),
            profile,
            width,
            height,
            bitrate: profile.bitrate,
        })
    }

    fn host(path: &Path, options: [u32; 5], capture: Capture) -> Result<Transport> {
        let switch = match capture {
            Capture::Desktop => None,
            Capture::TabletAvc => Some("--tablet-avc"),
            Capture::TabletHevc => Some("--tablet-hevc"),
        };
        let mut child = Command::new(path)
            .args(options.map(|value| value.to_string()))
            .args(switch)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .map_err(|_| DesktopError::EncoderStart)?;
        let output = child.stdout.take().ok_or(DesktopError::EncoderStart)?;
        Ok(Transport::Host { child, output })
    }

    pub async fn next(&mut self) -> Result<Vec<u8>> {
        loop {
            if let Some(frame) = self.packets.next()? {
                return Ok(frame);
            }
            let length = match &mut self.transport {
                Transport::Host { output, .. } => output.read(&mut self.buffer).await,
                Transport::Recorder(channel) => channel.read(&mut self.buffer).await,
                Transport::Closed => return Err(DesktopError::Platform),
            }
            .map_err(|_| DesktopError::Platform)?;
            if length == 0 {
                if let Transport::Host { child, .. } = &mut self.transport {
                    if child
                        .wait()
                        .await
                        .is_ok_and(|status| status.code() == Some(PERMISSION_EXIT))
                    {
                        return Err(DesktopError::ScreenPermission);
                    }
                }
                return Err(DesktopError::Platform);
            }
            self.packets.push(&self.buffer[..length])?;
        }
    }

    pub fn info(&self) -> super::codec::EncoderInfo {
        super::codec::EncoderInfo {
            video_codec: self.profile.codec,
            ..Default::default()
        }
    }

    pub async fn stop(&mut self) {
        let transport = std::mem::replace(&mut self.transport, Transport::Closed);
        let Transport::Host { mut child, .. } = transport else {
            return;
        };
        child.stdin.take();
        if let Err(error) = child.kill().await {
            if error.kind() != std::io::ErrorKind::InvalidInput {
                eprintln!("desktop encoder cleanup: {error}");
            }
        }
    }

    pub async fn update(&mut self, profile: Profile) -> Result<bool> {
        // Both capture paths apply frame-rate/bitrate changes in place. Restarting
        // the helper here interrupts video and can exhaust the session heartbeat during startup.
        if profile.width != self.profile.width
            || profile.codec != self.profile.codec
            || matches!(self.transport, Transport::Closed)
        {
            return Ok(false);
        }
        self.control(profile.bitrate, profile.fps).await?;
        self.profile = profile;
        self.bitrate = profile.bitrate;
        Ok(true)
    }

    pub async fn request_keyframe(&mut self) -> Result<()> {
        if !matches!(self.transport, Transport::Closed) {
            self.control(0, 0).await?;
        }
        Ok(())
    }

    async fn control(&mut self, bitrate: u32, fps: u32) -> Result<()> {
        let input: &mut (dyn tokio::io::AsyncWrite + Unpin + Send) = match &mut self.transport {
            Transport::Host { child, .. } => child.stdin.as_mut().ok_or(DesktopError::Platform)?,
            Transport::Recorder(channel) => channel,
            Transport::Closed => return Err(DesktopError::Platform),
        };
        let mut message = Vec::with_capacity(12);
        message.extend(0x3257_5343_u32.to_le_bytes());
        message.extend(bitrate.to_le_bytes());
        message.extend(fps.to_le_bytes());
        tokio::time::timeout(Duration::from_millis(250), input.write_all(&message))
            .await
            .map_err(|_| DesktopError::Platform)?
            .map_err(|_| DesktopError::Platform)
    }
}

pub(super) fn runtime_path(resource_dir: PathBuf) -> Result<PathBuf> {
    let relative = "resources/remote-desktop/runtime/desktop-video-macos";
    let path = resource_dir.join(relative);
    if path.is_file() {
        return Ok(path);
    }
    #[cfg(debug_assertions)]
    {
        let development = Path::new(env!("CARGO_MANIFEST_DIR")).join(relative);
        if development.is_file() {
            return Ok(development);
        }
    }
    Err(DesktopError::Platform)
}

#[cfg(test)]
#[path = "macos_encoder_tests.rs"]
mod tests;

use crate::adb::{self, Process};
use crate::assets::Assets;
use crate::control;
use crate::model::{Config, Error, Result};
use crate::wire;
use std::io::{BufRead, BufReader, Read};
use std::net::{Ipv4Addr, Shutdown, SocketAddr, TcpStream};
use std::process::Command;
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};
use uuid::Uuid;

const START_TIMEOUT: Duration = Duration::from_secs(8);
const SERVER: &str = "com.genymobile.scrcpy.Server";
// scrcpy 5.2 requests an independent display power group starting with Android 13.
const OWN_DISPLAY_GROUP_SDK: u32 = 33;

/// The randomly allocated loopback port is only required during the video/control handshake.
struct Forward<'a> {
    serial: &'a str,
    address: SocketAddr,
}

impl<'a> Forward<'a> {
    fn create(serial: &'a str, scid: &str) -> Result<Self> {
        let socket = format!("localabstract:scrcpy_{scid}");
        let port = adb::execute(adb::target(serial).args(["forward", "tcp:0", &socket]))?;
        let port = port.trim().parse::<u16>().map_err(|_| Error::Adb)?;
        Ok(Self {
            serial,
            address: (Ipv4Addr::LOCALHOST, port).into(),
        })
    }

    fn connect(&self) -> Result<TcpStream> {
        let socket = TcpStream::connect_timeout(&self.address, Duration::from_secs(1))
            .map_err(|_| Error::Start)?;
        socket.set_nodelay(true).map_err(|_| Error::Start)?;
        socket
            .set_write_timeout(Some(Duration::from_secs(2)))
            .map_err(|_| Error::Start)?;
        Ok(socket)
    }

    fn video(&self, child: &mut Process) -> Result<TcpStream> {
        let deadline = Instant::now() + START_TIMEOUT;
        while Instant::now() < deadline && matches!(child.0.try_wait(), Ok(None)) {
            let mut socket = self.connect()?;
            socket
                .set_read_timeout(Some(START_TIMEOUT))
                .map_err(|_| Error::Start)?;
            if socket.read_exact(&mut [0u8]).is_ok() {
                return Ok(socket);
            }
            thread::sleep(Duration::from_millis(30));
        }
        Err(Error::Start)
    }
}

impl Drop for Forward<'_> {
    fn drop(&mut self) {
        let port = format!("tcp:{}", self.address.port());
        if adb::cleanup(adb::target(self.serial).args(["forward", "--remove", &port])).is_err() {
            eprintln!("Android display forward was already disconnected");
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Startup {
    Display(u32),
    Starting(String, u32),
    Failed,
}

// scrcpy 5.2 dispatches START_APP asynchronously without a control-channel acknowledgement.
// Check the selected target before publishing a tab, including after a cached app was uninstalled.
fn startup_event(line: &str) -> Option<Startup> {
    if let Some((_, message)) = line.split_once("New display: ") {
        let (_, id) = message.split_once("(id=")?;
        let id = id.strip_suffix(')')?.parse().ok()?;
        return Some(if id == 0 {
            Startup::Failed
        } else {
            Startup::Display(id)
        });
    }
    if line.contains("No app found for package")
        || line.contains("No known display id to start app")
    {
        return Some(Startup::Failed);
    }
    let (prefix, id) = line.rsplit_once("] on display ")?;
    let (_, package) = prefix.rsplit_once(" [")?;
    let id = id.strip_suffix("...")?.parse().ok()?;
    Some(Startup::Starting(package.to_owned(), id))
}

fn configure(command: &mut Command, config: Config, scid: &str, sdk: u32) {
    command.args([
        "5.2",
        "tunnel_forward=true",
        "send_device_meta=false",
        "audio=false",
        "power_on=false",
        "cleanup=false",
        "clipboard_autosync=false",
        "flex_display=true",
        "vd_destroy_content=true",
        "vd_system_decorations=false",
        if config.computer_input {
            "display_ime_policy=hide"
        } else {
            "display_ime_policy=local"
        },
        "video_codec_options=i-frame-interval=2",
        &format!("scid={scid}"),
        &format!("vd_name=RemoteAI-{scid}"),
        &format!(
            "new_display={}x{}/{}",
            config.width, config.height, config.dpi
        ),
        &format!("max_fps={}", config.fps),
        &format!("video_bit_rate={}", config.bitrate),
        &format!("video_codec={}", config.codec.name()),
    ]);
    // A sleeping display can still send stale frames while ignoring touch. On older Android
    // versions, reporting activity could instead prolong the phone's own screen timeout.
    if sdk >= OWN_DISPLAY_GROUP_SDK {
        command.arg("keep_active=true");
    }
}

fn start(
    assets: &Assets,
    config: Config,
    scid: &str,
    sdk: u32,
) -> Result<(Process, mpsc::Receiver<Startup>)> {
    let mut command = assets.process(SERVER);
    configure(&mut command, config, scid, sdk);
    let mut process = Process::spawn(&mut command)?;
    let logs = process.0.stdout.take().ok_or(Error::Start)?;
    let (sender, receiver) = mpsc::channel();
    thread::spawn(move || {
        // Drain the pipe throughout the session, without retaining device/app log data.
        for line in BufReader::new(logs)
            .lines()
            .map_while(std::result::Result::ok)
        {
            if let Some(event) = startup_event(&line) {
                // The receiver is dropped when startup finishes or is cancelled.
                let _ = sender.send(event);
            }
        }
    });
    Ok((process, receiver))
}

pub(crate) struct Server {
    pub(crate) assets: Assets,
    pub(crate) control: TcpStream,
    pub(crate) display_id: u32,
    pub(crate) display_name: String,
    video: TcpStream,
    process: Process,
}

impl Server {
    pub(crate) fn launch(
        serial: &str,
        package: &str,
        config: Config,
        sdk: u32,
    ) -> Result<(Self, TcpStream)> {
        let assets = Assets::deploy(serial)?;
        let scid = format!("{:08x}", Uuid::new_v4().as_fields().0 & 0x7fff_ffff);
        let forward = Forward::create(serial, &scid)?;
        let (mut process, startup) = start(&assets, config, &scid, sdk)?;
        let mut video = forward.video(&mut process)?;
        let mut control = forward.connect()?;
        drop(forward);
        wire::handshake(&mut video, config.codec)?;
        let Ok(Startup::Display(display_id)) = startup.recv_timeout(START_TIMEOUT) else {
            return Err(Error::Start);
        };
        control::launch(&mut control, package)?;
        match startup.recv_timeout(START_TIMEOUT) {
            Ok(Startup::Starting(target, id)) if id == display_id && target == package => {}
            _ => return Err(Error::Start),
        }
        video.set_read_timeout(None).map_err(|_| Error::Start)?;
        let reader = video.try_clone().map_err(|_| Error::Start)?;
        Ok((
            Self {
                assets,
                control,
                display_id,
                display_name: format!("RemoteAI-{scid}"),
                video,
                process,
            },
            reader,
        ))
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        // EOF on control terminates scrcpy and releases its own virtual display. Never force-stop the app.
        let _ = self.control.shutdown(Shutdown::Both);
        let _ = self.video.shutdown(Shutdown::Both);
        // Process::drop reaps a stuck or disconnected shell after the graceful exit deadline.
        let _ = self.process.wait(Duration::from_millis(900));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Codec;

    #[test]
    fn only_independent_displays_report_activity_and_never_power_on_the_phone() {
        let config = Config {
            width: 720,
            height: 1280,
            dpi: 300,
            fps: 60,
            bitrate: 6_000_000,
            fit: false,
            codec: Codec::H264,
            computer_input: false,
        };
        for (sdk, independent) in [
            (29, false),
            (31, false),
            (32, false),
            (33, true),
            (35, true),
        ] {
            let mut command = Command::new("adb");
            configure(&mut command, config, "12345678", sdk);
            let args: Vec<_> = command
                .get_args()
                .map(|arg| arg.to_str().unwrap())
                .collect();
            assert!(args.contains(&"new_display=720x1280/300"));
            assert_eq!(args.contains(&"keep_active=true"), independent, "SDK {sdk}");
            assert!(args.contains(&"power_on=false"));
            assert!(!args.contains(&"power_on=true"));
            assert!(!args.iter().any(
                |arg| arg.starts_with("stay_awake=") || arg.starts_with("screen_off_timeout=")
            ));
        }
    }

    #[test]
    fn launch_tracks_the_exact_package_and_non_primary_display() {
        assert_eq!(
            startup_event("INFO: New display: 720x1280/300 (id=6)"),
            Some(Startup::Display(6))
        );
        assert_eq!(
            startup_event("INFO: New display: 720x1280/300 (id=0)"),
            Some(Startup::Failed)
        );
        assert_eq!(
            startup_event("WARN: No app found for package \"org.test.app\""),
            Some(Startup::Failed)
        );
        assert_eq!(
            startup_event("INFO: Starting app \"Test [demo]\" [org.test.app] on display 6..."),
            Some(Startup::Starting("org.test.app".into(), 6))
        );
    }
}

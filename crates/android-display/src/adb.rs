use crate::model::{Device, DeviceStatus, Error, Result};
use std::env;
use std::io::{Read, Write};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

const LIMIT: u64 = 32 * 1024 * 1024;
const TIMEOUT: Duration = Duration::from_secs(15);

fn adb_path() -> PathBuf {
    let executable = if cfg!(windows) { "adb.exe" } else { "adb" };
    let mut roots: Vec<_> = ["ANDROID_HOME", "ANDROID_SDK_ROOT"]
        .iter()
        .filter_map(env::var_os)
        .map(PathBuf::from)
        .collect();
    if let Some(home) = env::var_os("LOCALAPPDATA") {
        roots.push(PathBuf::from(home).join("Android/Sdk"));
    }
    if let Some(home) = env::var_os("HOME") {
        roots.push(PathBuf::from(&home).join("Library/Android/sdk"));
        roots.push(PathBuf::from(home).join("Android/Sdk"));
    }
    roots
        .into_iter()
        .map(|root| root.join("platform-tools").join(executable))
        .find(|path| path.is_file())
        .unwrap_or_else(|| executable.into())
}

pub(crate) fn command() -> Command {
    let mut cmd = Command::new(adb_path());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    cmd
}

pub(crate) fn target(serial: &str) -> Command {
    let mut cmd = command();
    cmd.args(["-s", serial]);
    cmd
}

pub(crate) fn execute(cmd: &mut Command) -> Result<String> {
    run(cmd, None, TIMEOUT)
}

/// A device may wait for a confirmation dialog or verify a large APK before replying.
pub(crate) fn package_command(cmd: &mut Command, failure: Error) -> Result<()> {
    let (ok, text) = output(cmd, None, Duration::from_secs(180)).map_err(|error| match error {
        Error::Adb => Error::PackageUnknown,
        error => error,
    })?;
    if ok
        && text
            .lines()
            .last()
            .is_some_and(|line| line.trim() == "Success")
    {
        return Ok(());
    }
    Err(failure)
}

pub(crate) fn cleanup(cmd: &mut Command) -> Result<String> {
    run(cmd, None, Duration::from_secs(2))
}

fn run(cmd: &mut Command, input: Option<&str>, timeout: Duration) -> Result<String> {
    let (ok, text) = output(cmd, input, timeout)?;
    ok.then_some(text).ok_or(Error::Adb)
}

fn output(cmd: &mut Command, input: Option<&str>, timeout: Duration) -> Result<(bool, String)> {
    if input.is_some() {
        cmd.stdin(Stdio::piped());
    }
    let mut child = Process::spawn(cmd)?;
    if let Some(text) = input {
        let mut stdin = child.0.stdin.take().ok_or(Error::Adb)?;
        writeln!(stdin, "{text}").map_err(|_| Error::Adb)?;
    }
    let stdout = child.0.stdout.take().ok_or(Error::Adb)?;
    let reader = thread::spawn(move || {
        let mut text = String::new();
        stdout
            .take(LIMIT + 1)
            .read_to_string(&mut text)
            .map_err(|_| Error::Adb)?;
        (text.len() <= LIMIT as usize)
            .then_some(text)
            .ok_or(Error::Adb)
    });
    let success = child.wait(timeout)?;
    Ok((success, reader.join().map_err(|_| Error::Adb)??))
}

/// Every adb shell process is reaped even if initialization fails between the socket handshakes.
pub(crate) struct Process(pub(crate) Child);

impl Process {
    pub(crate) fn spawn(cmd: &mut Command) -> Result<Self> {
        cmd.spawn().map(Self).map_err(|error| match error.kind() {
            std::io::ErrorKind::NotFound => Error::AdbMissing,
            _ => Error::Adb,
        })
    }

    pub(crate) fn wait(&mut self, timeout: Duration) -> Result<bool> {
        let deadline = Instant::now() + timeout;
        loop {
            if let Some(status) = self.0.try_wait().map_err(|_| Error::Adb)? {
                return Ok(status.success());
            }
            if Instant::now() >= deadline {
                return Err(Error::Adb);
            }
            thread::sleep(Duration::from_millis(10));
        }
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        if !matches!(self.0.try_wait(), Ok(Some(_))) {
            // Process exit may race cancellation, including a disconnected USB transport.
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
}

pub(crate) fn devices() -> Result<Vec<Device>> {
    let output = execute(command().args(["devices", "-l"]))?;
    Ok(output.lines().filter_map(parse_device).collect())
}

pub(crate) fn parse_device(row: &str) -> Option<Device> {
    let mut parts = row.split_whitespace();
    let serial = parts.next()?;
    if serial.is_empty() || serial.len() > 255 || serial.starts_with('-') || !serial.is_ascii() {
        return None;
    }
    let status = match parts.next()? {
        "device" => DeviceStatus::Online,
        "unauthorized" => DeviceStatus::Unauthorized,
        "offline" | "no" => DeviceStatus::Offline,
        _ => return None,
    };
    let name = parts
        .find_map(|value| value.strip_prefix("model:"))
        .map(|name| name.replace('_', " "))
        .unwrap_or_else(|| serial.to_string());
    let wifi = serial.parse::<SocketAddr>().is_ok() || serial.contains("._adb-tls-connect.");
    Some(Device {
        serial: serial.into(),
        name,
        wifi,
        status,
    })
}

pub(crate) fn online(serial: &str) -> Result<Device> {
    devices()?
        .into_iter()
        .find(|device| device.serial == serial && device.status == DeviceStatus::Online)
        .ok_or(Error::Unavailable)
}

pub(crate) fn address(value: &str) -> Result<SocketAddr> {
    let endpoint = value.parse::<SocketAddr>().map_err(|_| Error::Invalid)?;
    let local = match endpoint.ip() {
        std::net::IpAddr::V4(ip) => ip.is_private() || ip.is_link_local(),
        std::net::IpAddr::V6(ip) => ip.is_unique_local() || ip.is_unicast_link_local(),
    };
    (local && endpoint.port() != 0)
        .then_some(endpoint)
        .ok_or(Error::Invalid)
}

pub(crate) fn connect(value: &str, code: Option<&str>) -> Result<()> {
    let endpoint = address(value)?.to_string();
    if let Some(pin) = code {
        if pin.len() != 6 || !pin.bytes().all(|b| b.is_ascii_digit()) {
            return Err(Error::Invalid);
        }
        // Do not disclose the pairing code in process arguments or diagnostic output.
        let text = run(command().args(["pair", &endpoint]), Some(pin), TIMEOUT)
            .map_err(|_| Error::Pair)?;
        return text
            .contains("Successfully paired")
            .then_some(())
            .ok_or(Error::Pair);
    }
    let text = execute(command().args(["connect", &endpoint])).map_err(|_| Error::Connect)?;
    if !text.starts_with("connected to ") && !text.starts_with("already connected to ") {
        return Err(Error::Connect);
    }
    Ok(())
}

pub(crate) fn disconnect(serial: &str) -> Result<()> {
    if !devices()?
        .iter()
        .any(|device| device.serial == serial && device.wifi)
    {
        return Err(Error::Invalid);
    }
    let text = execute(command().args(["disconnect", serial]))?;
    text.starts_with("disconnected")
        .then_some(())
        .ok_or(Error::Connect)
}

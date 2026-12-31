//! Direct ADB streams for local tablet displays. An online device or a loopback
//! address alone does not prove USB. The ADB server must attest the transport.
use crate::{adb, Device, DeviceStatus, Error, Result};
use std::{
    io::{Read, Write},
    net::{Ipv4Addr, SocketAddr, TcpStream},
    process::Command,
    time::Duration,
};

const SERVER_PORT: u16 = 5037;
const TIMEOUT: Duration = Duration::from_secs(2);

/// Both commands and discovery use the same local server, regardless of SDK environment overrides.
fn local_command() -> Command {
    let mut command = adb::command();
    command
        .env_remove("ADB_SERVER_SOCKET")
        .env_remove("ANDROID_ADB_SERVER_ADDRESS")
        .env_remove("ANDROID_ADB_SERVER_PORT")
        .env_remove("ANDROID_SERIAL")
        .args(["-H", "127.0.0.1", "-P", &SERVER_PORT.to_string()]);
    command
}

struct UsbDevice {
    device: Device,
    transport: u64,
}

fn field<'a>(record: &'a str, key: &str) -> Option<&'a str> {
    let mut values = record
        .lines()
        .filter_map(|line| line.trim().strip_prefix(key));
    let value = values.next()?.trim();
    values.next().is_none().then_some(value)
}

fn parse(record: &str) -> Option<UsbDevice> {
    if field(record, "connection_type:")? != "USB" {
        return None;
    }
    let serial = field(record, "serial:")?
        .strip_prefix('"')?
        .strip_suffix('"')?;
    if serial.is_empty()
        || serial.len() > 255
        || !serial
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_-.".contains(&c))
    {
        return None;
    }
    let status = match field(record, "state:")? {
        "DEVICE" => DeviceStatus::Online,
        "UNAUTHORIZED" => DeviceStatus::Unauthorized,
        _ => DeviceStatus::Offline,
    };
    let name = field(record, "model:")
        .map(|name| name.trim_matches('"'))
        .filter(|name| !name.is_empty() && name.len() <= 128)
        .unwrap_or(serial)
        .replace('_', " ");
    let transport = field(record, "transport_id:")?.parse().ok()?;
    (transport != 0).then(|| UsbDevice {
        device: Device {
            serial: serial.to_owned(),
            name,
            wifi: false,
            status,
            transport_id: Some(transport),
        },
        transport,
    })
}

fn server() -> Result<TcpStream> {
    let address = SocketAddr::from((Ipv4Addr::LOCALHOST, SERVER_PORT));
    let socket = TcpStream::connect_timeout(&address, TIMEOUT).map_err(|_| Error::Adb)?;
    socket
        .set_read_timeout(Some(TIMEOUT))
        .map_err(|_| Error::Adb)?;
    socket
        .set_write_timeout(Some(TIMEOUT))
        .map_err(|_| Error::Adb)?;
    socket.set_nodelay(true).map_err(|_| Error::Adb)?;
    Ok(socket)
}

/// A smart socket switches services only on an exact OKAY response. Never interpret
/// an error body as the beginning of the next service or a media handshake.
fn request(socket: &mut (impl Read + Write), service: &str) -> Result<()> {
    let frame = format!("{:04x}{service}", service.len());
    socket.write_all(frame.as_bytes()).map_err(|_| Error::Adb)?;
    let mut status = [0; 4];
    socket.read_exact(&mut status).map_err(|_| Error::Adb)?;
    (&status == b"OKAY").then_some(()).ok_or(Error::Unavailable)
}

// Windows often omits usb: and reports get-devpath as "unknown". Read one
// bounded snapshot of ADB's structured track-devices response instead.
fn snapshot() -> Result<Vec<UsbDevice>> {
    let mut socket = server()?;
    request(&mut socket, "host:track-devices-proto-text")?;
    let mut header = [0; 4];
    socket.read_exact(&mut header).map_err(|_| Error::Adb)?;
    let length = std::str::from_utf8(&header)
        .ok()
        .and_then(|s| u16::from_str_radix(s, 16).ok())
        .ok_or(Error::Adb)?;
    let mut bytes = vec![0; length.into()];
    socket.read_exact(&mut bytes).map_err(|_| Error::Adb)?;
    let data = String::from_utf8(bytes).map_err(|_| Error::Adb)?;
    Ok(data
        .split("device {")
        .skip(1)
        .filter_map(|part| part.split_once('}').and_then(|(record, _)| parse(record)))
        .collect())
}

/// Enumerate only confirmed USB devices, including devices awaiting user approval.
pub fn devices() -> Result<Vec<Device>> {
    let snapshot = match snapshot() {
        Ok(devices) => devices,
        Err(Error::Adb) => {
            adb::execute(local_command().arg("devices"))?;
            snapshot()?
        }
        Err(error) => return Err(error),
    };
    Ok(snapshot.into_iter().map(|item| item.device).collect())
}

fn resolve(serial: &str) -> Result<UsbDevice> {
    let mut matches = snapshot()?
        .into_iter()
        .filter(|item| item.device.serial == serial && item.device.status == DeviceStatus::Online);
    let device = matches.next().ok_or(Error::Unavailable)?;
    matches
        .next()
        .is_none()
        .then_some(device)
        .ok_or(Error::Invalid)
}

/// Captured when opening a physical USB media stream. Never construct from an IPC request.
pub struct RefreshTarget {
    serial: String,
    transport: u64,
}

impl RefreshTarget {
    fn for_device(usb: UsbDevice) -> Option<Self> {
        (usb.device.name == "24091RPADC").then_some(Self {
            serial: usb.device.serial,
            transport: usb.transport,
        })
    }

    /// Only the temporary 144 Hz operation is available. The tablet independently
    /// validates the foreground app, surface, OS, power mode and user preferences.
    pub fn enable(&self) -> Result<RefreshLease> {
        let mut socket = server()?;
        let current = resolve(&self.serial)?;
        if current.transport != self.transport || Self::for_device(current).is_none() {
            return Err(Error::Unavailable);
        }
        request(
            &mut socket,
            &format!("host:transport-id:{}", self.transport),
        )?;
        let script = include_str!("../scripts/tablet-refresh.sh").replace('\r', "");
        request(&mut socket, &format!("shell,raw:{script}"))?;
        let mut applied = [0; 4];
        socket
            .read_exact(&mut applied)
            .map_err(|_| Error::Unavailable)?;
        if &applied != b"OKAY" {
            return Err(Error::Unavailable);
        }
        Ok(RefreshLease(socket))
    }
}

/// Dropping the stream releases the temporary setting. The on-device timeout
/// also bounds its lifetime if the host is paused or loses power.
pub struct RefreshLease(TcpStream);

impl RefreshLease {
    /// Keep the restore guard alive. Never reapply a rate changed by Android.
    pub fn keep(&mut self) -> Result<()> {
        self.0.write_all(b"keep\n").map_err(|_| Error::Disconnected)
    }
}

impl Drop for RefreshLease {
    fn drop(&mut self) {
        // ADB may delay EOF after a client disconnect. Give the tablet an
        // explicit end-of-session signal without blocking the async worker.
        if self.0.set_nonblocking(true).is_ok() {
            let _ = self.0.write_all(b"quit\n");
        }
    }
}

/// Connect to the receiver's randomized loopback port through the selected USB transport.
/// There is no host listener or persistent forward rule to outlive a crash. Open the
/// server connection before resolving the transport ID so a server restart fails closed.
pub fn connect(serial: &str, tablet: u16) -> Result<(TcpStream, Option<RefreshTarget>)> {
    if !(32768..=60999).contains(&tablet) {
        return Err(Error::Invalid);
    }
    let mut socket = server()?;
    let device = resolve(serial)?;
    request(
        &mut socket,
        &format!("host:transport-id:{}", device.transport),
    )?;
    request(&mut socket, &format!("tcp:{tablet}"))?;
    socket.set_read_timeout(None).map_err(|_| Error::Adb)?;
    socket.set_write_timeout(None).map_err(|_| Error::Adb)?;
    Ok((socket, RefreshTarget::for_device(device)))
}

#[cfg(test)]
mod tests {
    use super::*;
    const TABLET: &str = "serial: \"abc\"\nstate: DEVICE\nmodel: \"Pad_7\"\nconnection_type: USB\ntransport_id: 17\n";

    #[test]
    fn only_positively_identified_usb_transports_are_accepted() {
        let tablet = parse(TABLET).unwrap();
        assert_eq!(tablet.transport, 17);
        assert_eq!(tablet.device.name, "Pad 7");
        assert_eq!(tablet.device.status, DeviceStatus::Online);
        assert_eq!(
            parse(&TABLET.replace("DEVICE", "UNAUTHORIZED"))
                .unwrap()
                .device
                .status,
            DeviceStatus::Unauthorized
        );
        for invalid in [
            TABLET.replace("USB", "SOCKET"),
            TABLET.replace("17", "0"),
            TABLET.replace("abc", "127.0.0.1:5555"),
            format!("{TABLET}connection_type: USB"),
        ] {
            assert!(parse(&invalid).is_none());
        }
    }

    #[test]
    fn refresh_is_limited_to_the_verified_usb_model() {
        assert!(RefreshTarget::for_device(parse(TABLET).unwrap()).is_none());
        let target =
            RefreshTarget::for_device(parse(&TABLET.replace("Pad_7", "24091RPADC")).unwrap())
                .unwrap();
        assert_eq!(target.serial, "abc");
        assert_eq!(target.transport, 17);
    }

    #[test]
    fn dropping_refresh_lease_explicitly_releases_the_rate() {
        let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let mut lease = RefreshLease(TcpStream::connect(listener.local_addr().unwrap()).unwrap());
        let (mut tablet, _) = listener.accept().unwrap();
        tablet.set_read_timeout(Some(TIMEOUT)).unwrap();
        lease.keep().unwrap();
        drop(lease);
        let mut lines = String::new();
        tablet.read_to_string(&mut lines).unwrap();
        assert_eq!(lines, "keep\nquit\n");
    }

    #[test]
    fn service_requires_a_complete_success_reply_and_leaves_the_stream_intact() {
        struct Socket(Vec<u8>, &'static [u8]);
        impl Write for Socket {
            fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
                self.0.write(bytes)
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        impl Read for Socket {
            fn read(&mut self, bytes: &mut [u8]) -> std::io::Result<usize> {
                self.1.read(bytes)
            }
        }
        let mut socket = Socket(vec![], b"OKAYOKAYmedia");
        request(&mut socket, "host:transport-id:17").unwrap();
        request(&mut socket, "tcp:55201").unwrap();
        assert_eq!(socket.0, b"0014host:transport-id:170009tcp:55201");
        assert_eq!(socket.1, b"media");
        for reply in [&b"FAIL0004OKAY"[..], b"OK", b"0000"] {
            assert!(request(&mut Socket(vec![], reply), "tcp:55201").is_err());
        }
        for port in [0, 80, 1024, 32767, 61000] {
            assert!(matches!(connect("test", port), Err(Error::Invalid)));
        }
    }

    #[test]
    #[ignore = "requires an authorized USB tablet selected by REMOTEAI_TEST_TABLET"]
    fn resolves_only_the_selected_physical_transport() {
        let serial = std::env::var("REMOTEAI_TEST_TABLET").unwrap();
        assert!(devices()
            .unwrap()
            .iter()
            .any(|device| device.serial == serial));
        let mut socket = server().unwrap();
        let id = resolve(&serial).unwrap().transport;
        request(&mut socket, &format!("host:transport-id:{id}")).unwrap();
    }
}

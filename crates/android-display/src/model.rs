use serde::{Deserialize, Serialize};
use std::sync::Arc;
use thiserror::Error;
use uuid::Uuid;

pub type Result<T> = std::result::Result<T, Error>;

/// Only stable, localized error identifiers are passed back through the IPC bridge.
#[derive(Debug, Error, PartialEq, Eq)]
pub enum Error {
    #[error("client.androidDisplay.adbMissing")]
    AdbMissing,
    #[error("client.androidDisplay.adbFailed")]
    Adb,
    #[error("client.androidDisplay.connectFailed")]
    Connect,
    #[error("client.androidDisplay.pairFailed")]
    Pair,
    #[error("client.androidDisplay.invalid")]
    Invalid,
    #[error("client.androidDisplay.unavailable")]
    Unavailable,
    #[error("client.androidDisplay.dragUnavailable")]
    DragUnavailable,
    #[error("client.androidDisplay.catalogFailed")]
    Catalog,
    #[error("client.androidDisplay.unsupported")]
    Unsupported,
    #[error("client.androidDisplay.startFailed")]
    Start,
    #[error("client.androidDisplay.closed")]
    Closed,
    #[error("client.androidDisplay.disconnected")]
    Disconnected,
    #[error("client.androidDisplay.replaced")]
    Replaced,
    #[error("client.androidDisplay.busy")]
    Busy,
    #[error("client.androidDisplay.inputUnavailable")]
    InputUnavailable,
    #[error("client.androidDisplay.computerInputRequires")]
    ComputerInputRequires,
    #[error("client.androidDisplay.invalidApk")]
    InvalidApk,
    #[error("client.androidDisplay.apkTooLarge")]
    ApkTooLarge,
    #[error("client.androidDisplay.transferFailed")]
    Transfer,
    #[error("client.androidDisplay.installFailed")]
    Install,
    #[error("client.androidDisplay.uninstallFailed")]
    Uninstall,
    #[error("client.androidDisplay.systemApp")]
    SystemApp,
    #[error("client.androidDisplay.packageUnknown")]
    PackageUnknown,
}

#[derive(Clone, Copy, Serialize, Deserialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Codec {
    H264,
    Vp8,
}

impl Codec {
    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::H264 => "h264",
            Self::Vp8 => "vp8",
        }
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Config {
    pub width: u16,
    pub height: u16,
    pub dpi: u16,
    pub fps: u16,
    /// Bits per second.
    pub bitrate: u32,
    pub fit: bool,
    pub codec: Codec,
    /// Older clients omit this preference and keep the phone keyboard.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub computer_input: bool,
}

impl Config {
    pub(crate) fn validate(&self) -> Result<()> {
        let valid = (240..=4096).contains(&self.width)
            && (240..=4096).contains(&self.height)
            && u32::from(self.width) * u32::from(self.height) <= 4096 * 2160
            && (96..=640).contains(&self.dpi)
            && (1..=120).contains(&self.fps)
            && (250_000..=40_000_000).contains(&self.bitrate);
        valid.then_some(()).ok_or(Error::Invalid)
    }
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DeviceStatus {
    Online,
    Unauthorized,
    Offline,
}

#[derive(Serialize, Debug, Clone)]
pub struct Device {
    pub serial: String,
    pub name: String,
    pub wifi: bool,
    pub status: DeviceStatus,
    /// Local ADB connection identity, never a device identifier for the viewer.
    #[serde(skip)]
    pub transport_id: Option<u64>,
}

impl Device {
    pub(crate) fn reconnected(&self, devices: &[Self]) -> bool {
        devices.iter().any(|current| {
            current.serial == self.serial
                && current.status == DeviceStatus::Online
                && matches!((self.transport_id, current.transport_id), (Some(old), Some(new)) if old != new)
        })
    }
}

#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct App {
    pub package: String,
    pub name: String,
    pub version: String,
    pub icon: String,
    pub audio: bool,
    /// This host and Android version can hide the IME on a single virtual display.
    #[serde(rename = "supportsComputerInput", default)]
    pub supports_computer_input: bool,
    /// Determined by the host for the active Android user, never supplied by the launcher helper.
    #[serde(skip_deserializing)]
    pub removable: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tab {
    pub id: Uuid,
    pub serial: String,
    pub app: Arc<App>,
    pub display_id: u32,
    pub config: Config,
    pub connected: bool,
    /// A short unplug can fall entirely between two device list updates.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub device_reconnected: bool,
    /// Older hosts only understand single-finger touch and scroll events.
    pub supports_pinch: bool,
}

/// Only advertised by hosts that can provision a missing ADB for the current user.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum AdbInstall {
    #[default]
    Available,
    Downloading,
    Installing,
    DownloadFailed,
    VerificationFailed,
    InstallFailed,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct State {
    pub devices: Vec<Device>,
    pub sessions: Vec<Tab>,
    pub device_error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub adb_install: Option<AdbInstall>,
}

#[derive(Serialize)]
pub struct Page {
    pub apps: Vec<Arc<App>>,
    pub total: usize,
    /// An older host omits this field. Null means the active Android user could not be verified.
    #[serde(rename = "packageUser")]
    pub package_user: Option<u32>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Input {
    Key {
        code: u32,
        down: bool,
        meta: u32,
    },
    Text {
        text: String,
    },
    /// One committed edit from the viewer's IME, never its unfinished composition.
    Commit {
        text: String,
    },
    Touch {
        action: u8,
        x: u16,
        y: u16,
        width: u16,
        height: u16,
    },
    /// One frame of a two-finger gesture, in the same video pixel space as a tap.
    Pinch {
        action: u8,
        x: u16,
        y: u16,
        x2: u16,
        y2: u16,
        width: u16,
        height: u16,
    },
    Scroll {
        x: u16,
        y: u16,
        width: u16,
        height: u16,
        dx: i16,
        dy: i16,
    },
}

#[derive(Deserialize, Clone, Copy)]
#[serde(deny_unknown_fields)]
pub struct Reader {
    pub id: Uuid,
    pub binding: Uuid,
    pub sequence: u64,
}

/// A closed set of operations. No path, shell fragment, arbitrary key code or ADB service is accepted.
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    State,
    InstallAdb {},
    Apps {
        serial: String,
        offset: usize,
        refresh: bool,
    },
    BeginInstall {
        serial: String,
        user: u32,
        size: u64,
    },
    WriteInstall {
        upload: Uuid,
        offset: u64,
        data: String,
    },
    CancelInstall {
        upload: Uuid,
    },
    FinishInstall {
        upload: Uuid,
    },
    Uninstall {
        serial: String,
        user: u32,
        package: String,
    },
    Connect {
        address: String,
    },
    Pair {
        address: String,
        code: String,
    },
    Disconnect {
        serial: String,
    },
    Open {
        serial: String,
        package: String,
        config: Config,
    },
    Close {
        id: Uuid,
    },
    Restart {
        id: Uuid,
        config: Config,
    },
    Resize {
        id: Uuid,
        width: u16,
        height: u16,
        fit: bool,
    },
    Attach {
        id: Uuid,
        audio: bool,
    },
    Detach {
        id: Uuid,
        binding: Uuid,
    },
    Reset {
        id: Uuid,
        binding: Uuid,
    },
    Input {
        id: Uuid,
        binding: Uuid,
        sequence: u64,
        events: Vec<Input>,
    },
    Read {
        reader: Reader,
    },
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum Reply {
    State(State),
    Apps(Page),
    Upload {
        upload: Uuid,
    },
    Tab(Tab),
    Viewer {
        binding: Uuid,
    },
    Media {
        data: String,
    },
    /// Existing viewers ignore the input response. Confirmed edits retain the empty reply.
    #[serde(rename_all = "camelCase")]
    Input {
        edit_unconfirmed: bool,
    },
    Done,
}

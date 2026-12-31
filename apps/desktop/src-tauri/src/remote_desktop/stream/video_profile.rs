//! Capture limits shared with the isolated WebRTC transport benchmark.
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum VideoCodec {
    #[default]
    H264,
    H265,
}

/// Validated capture/encoder limits; no caller-supplied paths or process arguments cross IPC.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Profile {
    #[serde(default)]
    pub codec: VideoCodec,
    #[serde(default)]
    pub adaptive_fps: bool,
    #[serde(default)]
    pub adaptive_resolution: bool,
    pub width: u32,
    pub fps: u32,
    pub bitrate: u32,
}

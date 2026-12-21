use super::{Endpoint, UNAVAILABLE};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Deserialize;
use serde_json::Value;
use std::time::{Duration, Instant};

pub(super) const FRAME_BYTES: usize = 6 * 1024 * 1024;
pub(super) const CHUNK_BYTES: usize = 256 * 1024;
const ASSEMBLY_TIMEOUT: Duration = Duration::from_secs(20);

pub(super) fn endpoint_url(base: &str, endpoint: Endpoint) -> Result<String, String> {
    let mut url = url::Url::parse(base).map_err(|_| UNAVAILABLE)?;
    let scheme = match url.scheme() {
        "https" => "wss",
        "http" => "ws",
        _ => return Err(UNAVAILABLE.into()),
    };
    if !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(UNAVAILABLE.into());
    }
    url.set_scheme(scheme).map_err(|_| UNAVAILABLE)?;
    let suffix = match endpoint {
        Endpoint::Messages => "lounge/socket",
        Endpoint::Transfers => "device-chat",
    };
    url.set_path(&format!("{}/{suffix}", url.path().trim_end_matches('/')));
    Ok(url.into())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Chunk {
    #[serde(default)]
    pub binary: bool,
    pub offset: usize,
    pub total: usize,
    pub data: String,
}
impl Chunk {
    pub(super) fn validate(&self) -> Result<(), String> {
        if self.total == 0
            || self.total > FRAME_BYTES
            || self.binary && (self.offset != 0 || self.total > CHUNK_BYTES)
            || self.offset >= self.total
            || self.data.is_empty()
            || self.data.len() > CHUNK_BYTES.div_ceil(3) * 4
        {
            return Err(UNAVAILABLE.into());
        }
        Ok(())
    }
}

#[derive(Default)]
pub(super) struct Assembly {
    bytes: Vec<u8>,
    total: usize,
    started: Option<Instant>,
}
impl Assembly {
    pub(super) fn expired(&self) -> bool {
        self.started
            .is_some_and(|time| time.elapsed() >= ASSEMBLY_TIMEOUT)
    }
    pub(super) fn push(&mut self, chunk: Chunk) -> Result<Option<String>, String> {
        chunk.validate()?;
        if chunk.binary || self.expired() || chunk.offset != self.bytes.len() {
            return Err(UNAVAILABLE.into());
        }
        if self.started.is_none() {
            self.total = chunk.total;
            self.started = Some(Instant::now());
        }
        let bytes = STANDARD.decode(&chunk.data).map_err(|_| UNAVAILABLE)?;
        if chunk.total != self.total
            || bytes.is_empty()
            || bytes.len() > CHUNK_BYTES
            || self.bytes.len() + bytes.len() > self.total
        {
            return Err(UNAVAILABLE.into());
        }
        self.bytes.extend_from_slice(&bytes);
        if self.bytes.len() != self.total {
            return Ok(None);
        }
        let frame = String::from_utf8(std::mem::take(&mut self.bytes)).map_err(|_| UNAVAILABLE)?;
        self.started = None;
        self.total = 0;
        Ok(Some(frame))
    }

    pub(super) fn records(&self, chunk: Chunk) -> Result<Vec<Vec<u8>>, String> {
        chunk.validate()?;
        if !chunk.binary || self.started.is_some() {
            return Err(UNAVAILABLE.into());
        }
        let bytes = STANDARD.decode(chunk.data).map_err(|_| UNAVAILABLE)?;
        if bytes.len() != chunk.total {
            return Err(UNAVAILABLE.into());
        }
        crate::remote_chat::bulk::lounge_frames(&bytes).ok_or_else(|| UNAVAILABLE.into())
    }
}

/// Only opt-in attachment sockets may negotiate a shared binary lane. No remote control or file socket.
pub(super) fn outgoing(data: &str, endpoint: Endpoint) -> Result<Value, String> {
    let mut frame: Value = serde_json::from_str(data).map_err(|_| UNAVAILABLE)?;
    let kind = frame["type"].as_str().ok_or(UNAVAILABLE)?;
    if endpoint == Endpoint::Transfers {
        if !matches!(
            kind,
            "authenticate"
                | "renew-auth"
                | "signal"
                | "relay"
                | "peer-close"
                | "history-generations"
                | "attachment-available"
                | "attachment-connect"
                | "attachment-release"
                | "image-copy-put"
                | "image-copy-get"
                | "image-copy-cancel"
                | "ping"
        ) {
            return Err(UNAVAILABLE.into());
        }
        if kind == "authenticate" {
            if frame["role"] != "lounge" {
                return Err(UNAVAILABLE.into());
            }
            let images = frame["purpose"] == "attachments"
                && frame["imageStreamV1"] == true
                && frame["fileBulkV1"] == true;
            frame["binaryRelay"] = images.into();
            frame["fileBulkV1"] = images.into();
            frame["fileConnectionV1"] = false.into();
            frame.as_object_mut().ok_or(UNAVAILABLE)?.remove("tcpPunch");
            frame["nativeTraversal"] = false.into();
        }
    }
    Ok(frame)
}

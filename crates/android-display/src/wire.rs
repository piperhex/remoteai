//! scrcpy 5.2 video protocol. The top bit denotes session metadata, not a packet length.
use crate::model::{Codec, Error, Result};
use std::io::Read;

pub(crate) const KEY: u8 = 1;
pub(crate) const DELTA: u8 = 2;
pub(crate) const PCM: u8 = 3;
pub(crate) const NO_AUDIO: u8 = 4;
pub(crate) const MAX_PACKET: usize = 8 * 1024 * 1024;
const SESSION_FLAG: u64 = 1 << 63;
const CONFIG_FLAG: u64 = 1 << 62;
const KEY_FLAG: u64 = 1 << 61;

pub(crate) fn handshake(reader: &mut impl Read, codec: Codec) -> Result<()> {
    let mut name = [0; 4];
    reader.read_exact(&mut name).map_err(|_| Error::Start)?;
    let expected = match codec {
        Codec::H264 => *b"h264",
        Codec::Vp8 => *b"\0vp8",
    };
    (name == expected).then_some(()).ok_or(Error::Start)
}

#[derive(Default)]
pub(crate) struct Video {
    pub(crate) width: u16,
    pub(crate) height: u16,
    pub(crate) config: Vec<u8>,
    pub(crate) data: Vec<u8>,
}

pub(crate) enum Event {
    Size,
    Config,
    Frame { key: bool, pts: u64 },
}

impl Video {
    pub(crate) fn next(&mut self, reader: &mut impl Read) -> Result<Event> {
        let mut bytes = [0; 12];
        reader
            .read_exact(&mut bytes)
            .map_err(|_| Error::Disconnected)?;
        let mut fields = bytes
            .chunks_exact(4)
            .map(|chunk| u32::from_be_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
        let high = fields.next().ok_or(Error::Disconnected)?;
        let low = fields.next().ok_or(Error::Disconnected)?;
        let length = fields.next().ok_or(Error::Disconnected)?;
        let flags = (u64::from(high) << 32) | u64::from(low);
        if flags & SESSION_FLAG != 0 {
            if !(1..=8192).contains(&low) || !(1..=8192).contains(&length) {
                return Err(Error::Disconnected);
            }
            self.width = low as u16;
            self.height = length as u16;
            self.config.clear();
            return Ok(Event::Size);
        }
        let size = length as usize;
        if self.width == 0 || size == 0 || size > MAX_PACKET {
            return Err(Error::Disconnected);
        }
        let config = flags & CONFIG_FLAG != 0;
        let payload = if config {
            &mut self.config
        } else {
            &mut self.data
        };
        payload.resize(size, 0);
        reader
            .read_exact(payload)
            .map_err(|_| Error::Disconnected)?;
        if config {
            return Ok(Event::Config);
        }
        Ok(Event::Frame {
            key: flags & KEY_FLAG != 0,
            pts: flags & (KEY_FLAG - 1),
        })
    }

    pub(crate) fn packet(&self, key: bool, pts: u64) -> Vec<u8> {
        let prefix = if key { self.config.as_slice() } else { &[] };
        let mut output = header(
            if key { KEY } else { DELTA },
            pts,
            prefix.len() + self.data.len(),
        );
        output[5..7].copy_from_slice(&self.width.to_be_bytes());
        output[7..9].copy_from_slice(&self.height.to_be_bytes());
        output.extend_from_slice(prefix);
        output.extend_from_slice(&self.data);
        output
    }
}

/// Batches use a 17-byte big-endian envelope followed by H.264 Annex B, VP8 or stereo PCM.
pub(crate) fn header(kind: u8, pts: u64, size: usize) -> Vec<u8> {
    let mut data = Vec::with_capacity(17 + size);
    data.push(kind);
    data.extend_from_slice(&(size as u32).to_be_bytes());
    data.extend_from_slice(&[0; 4]);
    data.extend_from_slice(&pts.to_be_bytes());
    data
}

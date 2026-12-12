//! Validate the complete fragment chain before releasing any part of a video access unit.
//! Depacketizers keep fragment state, so each access unit gets a fresh instance.
use super::super::{Hevc, MAX_BINARY_BYTES};
use bytes::Bytes;
use webrtc::rtp::{
    codecs::{h264::H264Packet, vp8::Vp8Packet},
    packetizer::Depacketizer,
};

#[derive(Default)]
pub(super) struct AccessUnit<D> {
    decoder: D,
    fragment: Option<u8>,
    data: Vec<u8>,
}

impl<D: VideoPayload> AccessUnit<D> {
    pub fn append(&mut self, payload: &Bytes) -> Option<()> {
        self.fragment = D::continuation(self.fragment, payload)?;
        let bytes = self.decoder.depacketize(payload).ok()?;
        if self.data.len() + bytes.len() > MAX_BINARY_BYTES {
            return None;
        }
        self.data.extend_from_slice(&bytes);
        Some(())
    }

    pub fn finish(self) -> Option<Bytes> {
        (self.fragment.is_none() && !self.data.is_empty()).then(|| self.data.into())
    }
}

pub(in super::super) trait VideoPayload: Depacketizer + Default + Send {
    // A later slice alone cannot establish a picture boundary. Otherwise return
    // whether the first slice belongs to an independently decodable picture.
    fn picture_start(data: &[u8]) -> Option<bool>;
    // None rejects the packet. Some(None) means the NAL is complete.
    fn continuation(open: Option<u8>, payload: &[u8]) -> Option<Option<u8>>;
}

fn fragment(open: Option<u8>, header: u8, mask: u8) -> Option<Option<u8>> {
    let kind = header & mask;
    match (header & 0xc0, open) {
        (0x80, None) => Some(Some(kind)),
        (0, Some(current)) if current == kind => Some(open),
        (0x40, Some(current)) if current == kind => Some(None),
        _ => None,
    }
}

// rtp 0.17's STAP-A parser expects both length octets past every NAL.
fn valid_stap(mut body: &[u8]) -> bool {
    if body.is_empty() {
        return false;
    }
    while let [high, low, rest @ ..] = body {
        let len = usize::from(u16::from_be_bytes([*high, *low]));
        if len == 0 || len > rest.len() {
            return false;
        }
        body = &rest[len..];
    }
    body.is_empty()
}

impl VideoPayload for H264Packet {
    fn picture_start(data: &[u8]) -> Option<bool> {
        // first_mb_in_slice is unsigned Exp-Golomb. Zero begins with a set bit.
        data.windows(5)
            .find(|p| p[..3] == [0, 0, 1] && matches!(p[3] & 0x1f, 1..=5))
            .filter(|p| p[4] & 0x80 != 0)
            .map(|p| p[3] & 0x1f == 5)
    }

    fn continuation(open: Option<u8>, payload: &[u8]) -> Option<Option<u8>> {
        match payload.first()? & 0x1f {
            28 => fragment(open, *payload.get(1)?, 0x1f),
            24 if !valid_stap(&payload[1..]) => None,
            _ => open.is_none().then_some(None),
        }
    }
}

impl VideoPayload for Hevc {
    fn picture_start(data: &[u8]) -> Option<bool> {
        // first_slice_segment_in_pic_flag follows the two-byte HEVC NAL header.
        data.windows(6)
            .find(|p| p[..3] == [0, 0, 1] && (p[3] >> 1) & 0x3f <= 31)
            .filter(|p| p[5] & 0x80 != 0)
            .map(|p| matches!((p[3] >> 1) & 0x3f, 16..=21))
    }

    fn continuation(open: Option<u8>, payload: &[u8]) -> Option<Option<u8>> {
        if payload.first()? >> 1 & 0x3f == 49 {
            fragment(open, *payload.get(2)?, 0x3f)
        } else {
            open.is_none().then_some(None)
        }
    }
}

impl VideoPayload for Vp8Packet {
    fn picture_start(data: &[u8]) -> Option<bool> {
        Some(data.len() >= 10 && data[0] & 1 == 0 && data[3..6] == [0x9d, 0x01, 0x2a])
    }

    fn continuation(_: Option<u8>, _: &[u8]) -> Option<Option<u8>> {
        Some(None)
    }
}

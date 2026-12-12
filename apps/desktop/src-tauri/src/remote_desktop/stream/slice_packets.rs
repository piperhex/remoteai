//! RFC 6184 section 5.7.1. Slice-threaded encoders can emit dozens of tiny NALs per frame.
//! Aggregate adjacent non-IDR slices only within one access unit, before RTP sequence assignment.
//! The mode-1 H264Payloader passes through a complete STAP-A that fits its payload budget.

const MAX_PAYLOAD: usize = 1100;
const MAX_SLICES: usize = 8;
const MAX_SCAN: usize = 64 * 1024;
const START: [u8; 3] = [0, 0, 1];
const STAP_A: u8 = 24;

#[derive(Default)]
struct Group {
    start: usize,
    end: usize,
    count: usize,
    nri: u8,
    bytes: Vec<u8>,
}

impl Group {
    fn flush(&mut self, input: &[u8], output: &mut Vec<u8>, copied: &mut usize) {
        if self.count > 1 {
            if output.is_empty() {
                output.reserve(input.len());
            }
            output.extend_from_slice(&input[*copied..self.start]);
            output.push(STAP_A | self.nri);
            output.extend_from_slice(&self.bytes);
            *copied = self.end;
        }
        self.nri = 0;
        self.count = 0;
        self.bytes.clear();
    }

    fn fits(&self, len: usize) -> bool {
        self.count < MAX_SLICES && 1 + self.bytes.len() + 2 + len <= MAX_PAYLOAD
    }

    fn add(&mut self, start: usize, nal: &[u8]) {
        if self.count == 0 {
            self.start = start;
        }
        self.end = start + nal.len();
        self.nri = self.nri.max(nal[0] & 0x60);
        self.count += 1;
        self.bytes.extend((nal.len() as u16).to_be_bytes());
        self.bytes.extend_from_slice(nal);
    }
}

pub(super) fn aggregate(input: Vec<u8>) -> Vec<u8> {
    if input.len() > MAX_SCAN {
        return input;
    }
    let mut group = Group::default();
    let mut output = Vec::new();
    let mut copied = 0;
    let mut delimiters = input
        .windows(3)
        .enumerate()
        .filter_map(|(offset, bytes)| (bytes == START).then_some(offset))
        .peekable();
    while let Some(offset) = delimiters.next() {
        let start = offset + START.len();
        let mut end = delimiters.peek().copied().unwrap_or(input.len());
        // Match the payloader's treatment of zero padding before the next start code.
        while end > start && end < input.len() && input[end - 1] == 0 {
            end -= 1;
        }
        let nal = &input[start..end];
        let eligible = nal.len() >= 3 && nal[0] & 0x9f == 1;
        if !eligible || !group.fits(nal.len()) {
            group.flush(&input, &mut output, &mut copied);
        }
        if eligible && (group.count > 0 || delimiters.peek().is_some()) && group.fits(nal.len()) {
            group.add(start, nal);
        }
    }
    group.flush(&input, &mut output, &mut copied);
    if output.is_empty() {
        return input;
    }
    output.extend_from_slice(&input[copied..]);
    output
}

#[cfg(test)]
mod tests {
    use super::*;
    use bytes::Bytes;
    use webrtc::rtp::{
        codecs::h264::{H264Packet, H264Payloader},
        packetizer::{Depacketizer, Payloader},
    };

    fn packets(frame: Vec<u8>) -> Vec<Bytes> {
        H264Payloader::default()
            .payload(1188, &frame.into())
            .unwrap()
    }

    fn unpack(packets: &[Bytes]) -> Vec<u8> {
        let mut decoder = H264Packet::default();
        packets
            .iter()
            .flat_map(|p| decoder.depacketize(p).unwrap())
            .collect()
    }

    #[test]
    fn sixteen_slices_share_two_packets_with_exact_h264_round_trip() {
        let mut frame = Vec::new();
        for i in 0..16 {
            frame.extend([0, 0, 0, 1, if i % 2 == 0 { 0x21 } else { 0x41 }, i, 0x80]);
        }
        let packed = packets(aggregate(frame.clone()));
        assert_eq!(packed.len(), 2);
        assert!(packed.iter().all(|packet| packet[0] == 0x58));
        assert_eq!(unpack(&packed), frame);
    }

    #[test]
    fn length_fields_and_escaped_data_do_not_create_annex_b_delimiters() {
        let mut frame = Vec::new();
        for size in [256, 512, 255] {
            frame.extend([0, 0, 0, 1, 1, 0, 0, 3, 1]);
            frame.extend(vec![0x80; size - 5]);
        }
        frame.extend([0, 0, 0, 0, 0, 1, 6, 0x80, 0x80]);
        let packed = packets(aggregate(frame.clone()));
        assert_eq!(packed.len(), 2);
        assert_eq!(packed[0][0], STAP_A);
        assert_eq!(unpack(&packed), unpack(&packets(frame)));
        let huge = vec![0u8; MAX_SCAN + 1];
        let ptr = huge.as_ptr();
        let unchanged = aggregate(huge);
        assert_eq!(unchanged.as_ptr(), ptr);
    }

    #[test]
    fn retains_parameter_sets_idr_sei_and_fragment_boundaries() {
        let mut frame = vec![
            0, 0, 1, 0x67, 4, 5, 0, 0, 0, 1, 0x68, 6, 7, 0, 0, 1, 0x65, 8, 9,
        ];
        let keyframe = frame.clone();
        assert_eq!(aggregate(keyframe.clone()), keyframe);
        for size in [3, 255, 256, 512, 2000, 3, 600, 500, 300] {
            frame.extend([0, 0, 1, 0x41]);
            frame.extend(vec![0x80; size]);
        }
        frame.extend([0, 0, 0, 1, 6, 0x80, 0x80]);
        let original = packets(frame.clone());
        let packed = packets(aggregate(frame));
        assert!(packed.len() < original.len());
        assert!(packed.iter().all(|p| p.len() <= 1188));
        assert_eq!(unpack(&packed), unpack(&original));
    }
}

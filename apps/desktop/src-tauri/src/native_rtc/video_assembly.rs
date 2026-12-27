//! A video access unit ends at its RTP marker. IPC uses its own presentation timestamp and
//! never needs the next unit's timestamp to calculate a duration.
use super::{MAX_BINARY_BYTES, MAX_BUFFERED_PACKETS, MAX_REORDER_DELAY};
use bytes::Bytes;
use std::{collections::BTreeMap, time::Duration};
use tokio::time::Instant;
use webrtc::rtp::packet::Packet;

#[path = "video_payload.rs"]
mod payload;
pub(super) use payload::VideoPayload;

pub(super) enum Assembly {
    Lost,
    Complete {
        timestamp: u32,
        data: Bytes,
        started: Instant,
        skipped: bool,
    },
}

struct Part {
    timestamp: u32,
    marker: bool,
    payload: Bytes,
    arrived: Instant,
}

// At 1200-byte MTU a 4 MiB access unit uses over 3500 packets. Allow for the fragment
// headers on the wire, then enforce the IPC bound again on the Annex B output.
const MAX_WIRE_BYTES: usize = MAX_BINARY_BYTES + 3 * MAX_BUFFERED_PACKETS as usize;
const RELAY_REPAIR_WINDOW: Duration = Duration::from_millis(170);

#[derive(Default)]
pub(super) struct Assembler<D> {
    packets: BTreeMap<i64, Part>,
    bytes: usize,
    expected: Option<i64>,
    incomplete: Option<u32>,
    missing_start: bool,
    cursor: Option<i64>,
    relay: bool,
    deadline: Option<Instant>,
    decoder: std::marker::PhantomData<D>,
}

impl<D: VideoPayload> Assembler<D> {
    pub fn set_relay(&mut self, relay: bool) {
        self.relay = relay;
    }

    fn window(&self) -> Duration {
        if self.relay {
            RELAY_REPAIR_WINDOW
        } else {
            MAX_REORDER_DELAY
        }
    }

    pub fn deadline(&self) -> Option<Instant> {
        self.deadline
    }

    fn sequence(&self, value: u16) -> i64 {
        let reference = self
            .expected
            .or_else(|| self.packets.first_key_value().map(|(&n, _)| n));
        let Some(reference) = reference else {
            return i64::from(value);
        };
        reference + i64::from(value.wrapping_sub(reference as u16) as i16)
    }

    pub fn push(&mut self, packet: Packet, now: Instant) -> Option<Assembly> {
        let seq = self.sequence(packet.header.sequence_number);
        if self.expected.is_some_and(|next| seq < next)
            || self.packets.contains_key(&seq)
            || self.incomplete == Some(packet.header.timestamp)
        {
            return None;
        }
        let mut overflow = None;
        if packet.payload.len() > MAX_WIRE_BYTES {
            return Some(Assembly::Lost);
        }
        while self.packets.len() >= usize::from(MAX_BUFFERED_PACKETS)
            || self.bytes + packet.payload.len() > MAX_WIRE_BYTES
        {
            overflow = Some(self.discard());
            if self.incomplete == Some(packet.header.timestamp)
                || self.expected.is_some_and(|next| seq < next)
            {
                return overflow;
            }
        }
        if self
            .packets
            .first_key_value()
            .is_some_and(|(&n, _)| seq < n)
        {
            self.cursor = None;
            self.missing_start = false;
        }
        let window = self.window();
        self.deadline.get_or_insert(now + window);
        self.bytes += packet.payload.len();
        self.packets.insert(
            seq,
            Part {
                timestamp: packet.header.timestamp,
                marker: packet.header.marker && !packet.payload.is_empty(),
                payload: packet.payload,
                arrived: now,
            },
        );
        overflow
    }

    fn consume(&mut self) -> Part {
        let (seq, part) = self.packets.pop_first().expect("nonempty RTP prefix");
        self.bytes -= part.payload.len();
        self.expected = Some(seq + 1);
        self.incomplete = None;
        self.missing_start = false;
        self.cursor = None;
        self.deadline = self
            .packets
            .first_key_value()
            .map(|(_, part)| part.arrived + self.window());
        part
    }

    fn discard(&mut self) -> Assembly {
        let first = self.consume();
        let mut marker = first.marker;
        while !marker
            && self
                .packets
                .first_key_value()
                .is_some_and(|(_, p)| p.timestamp == first.timestamp)
        {
            marker = self.consume().marker;
        }
        // When the marker itself is missing, keep rejecting late fragments of this timestamp.
        // The next access unit can re-anchor on a partition head with a different timestamp.
        self.incomplete = (!marker).then_some(first.timestamp);
        Assembly::Lost
    }

    // Each in-order packet advances the cursor once, even on large fragmented keyframes.
    // A slow but progressing frame may take longer than the reorder window. Packets *after*
    // a missing sequence never extend its deadline.
    fn ready(&mut self, now: Instant) -> Option<i64> {
        let (&start, first) = self.packets.first_key_value()?;
        let hole = self.expected.is_some_and(|next| next != start);
        if hole && self.incomplete.is_none() && self.deadline.is_some_and(|deadline| now < deadline)
        {
            return None;
        }
        if self.missing_start || !D::default().is_partition_head(&first.payload) {
            return None;
        }
        let mut seq = self.cursor.unwrap_or(start);
        while let Some(packet) = self.packets.get(&seq) {
            if !packet.payload.is_empty() && packet.timestamp != first.timestamp {
                return Some(seq - 1);
            }
            if packet.marker {
                return Some(seq);
            }
            seq += 1;
            self.cursor = Some(seq);
            if !hole {
                // Queued frames age while waiting for earlier repairs. A gap
                // cannot start another full timeout when it reaches the head.
                self.deadline = self.deadline.max(Some(packet.arrived + self.window()));
            }
        }
        None
    }

    pub fn pop(&mut self, now: Instant) -> Option<Assembly> {
        while self.packets.first_key_value().is_some_and(|(&seq, part)| {
            part.payload.is_empty() && self.expected.is_none_or(|next| seq == next)
        }) {
            self.consume();
        }
        if let Some(end) = self.ready(now) {
            if !self.packets[&end].marker {
                return Some(self.discard());
            }
            if let Some(event) = self.finish(end) {
                return Some(event);
            }
        }
        self.deadline
            .is_some_and(|at| now >= at)
            .then(|| self.discard())
    }

    fn finish(&mut self, end: i64) -> Option<Assembly> {
        let result = self.assemble(end).unwrap_or(Assembly::Lost);
        // The first sequence number is unknown at startup. A partition head can be
        // the last slice of a multi-slice IDR. Keep its original packets for repair,
        // and only reassemble after a lower sequence arrives or the window expires.
        if self.expected.is_none()
            && matches!(&result,
            Assembly::Complete { data, .. } if D::picture_start(data).is_none())
        {
            self.missing_start = true;
            return None;
        }
        while self
            .packets
            .first_key_value()
            .is_some_and(|(&seq, _)| seq <= end)
        {
            self.consume();
        }
        Some(result)
    }

    fn assemble(&self, end: i64) -> Option<Assembly> {
        let (&first, part) = self.packets.first_key_value()?;
        let gap = self.expected.is_some_and(|next| next != first);
        let skipped = gap && self.incomplete.is_none();
        let mut started = part.arrived;
        let timestamp = part.timestamp;
        let mut unit = payload::AccessUnit::<D>::default();
        for (_, part) in self.packets.range(..=end) {
            if part.payload.is_empty() {
                continue;
            }
            started = started.min(part.arrived);
            unit.append(&part.payload)?;
        }
        let data = unit.finish()?;
        // A lost marker leaves two possibilities: an entirely missing frame or a missing
        // first slice. Resume only if the bitstream proves this starts a new key picture.
        if gap && D::picture_start(&data) != Some(true) {
            return None;
        }
        Some(Assembly::Complete {
            timestamp,
            data,
            started,
            skipped,
        })
    }
}

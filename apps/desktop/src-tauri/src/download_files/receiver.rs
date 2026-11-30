//! Authenticated records are assembled, hashed and committed entirely in Rust.
use super::{
    disk,
    manifest::ManifestBuilder,
    model::{DownloadError, Record, Result, BLOCK_BYTES},
};
use chacha20poly1305::{
    aead::{Aead, Payload},
    ChaCha20Poly1305, KeyInit, Nonce,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::Path;
use uuid::Uuid;
use zeroize::Zeroizing;

const HEADER_BYTES: usize = 72;
const TAG_BYTES: usize = 16;
const RECORD_BYTES: usize = 16 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReceiverKey {
    pub key: Vec<u8>,
    pub transfer_id: String,
    pub epoch: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BlockRequest {
    transfer_id: String,
    epoch: String,
    manifest_id: String,
    request_id: String,
    request_number: u64,
    block: usize,
    granted: u64,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Receipt {
    pub complete: bool,
    pub received: u64,
}
struct Assembly {
    id: Uuid,
    block: usize,
    bytes: Vec<u8>,
    length: usize,
}
pub(super) struct Receiver {
    pub manifest: ManifestBuilder,
    key: Zeroizing<Vec<u8>>,
    id: Uuid,
    epoch: Uuid,
    sequence: u32,
    committed: Vec<bool>,
    pending: Option<Assembly>,
    request_number: u64,
    granted: u64,
}
impl Receiver {
    pub fn accept_batch(
        &mut self,
        directory: &Path,
        record: &mut Record,
        mut bytes: &[u8],
    ) -> Result<Receipt> {
        let mut receipt = Receipt {
            complete: false,
            received: record.task.received,
        };
        while !bytes.is_empty() {
            if bytes.len() < HEADER_BYTES + TAG_BYTES {
                return Err(DownloadError::Invalid);
            }
            let length = u32::from_be_bytes([bytes[64], bytes[65], bytes[66], bytes[67]]) as usize;
            let end = HEADER_BYTES + length + TAG_BYTES;
            if end > bytes.len() || end > RECORD_BYTES {
                return Err(DownloadError::Invalid);
            }
            receipt = self.accept(directory, record, &bytes[..end])?;
            bytes = &bytes[end..];
        }
        Ok(receipt)
    }
    pub fn new(manifest: ManifestBuilder, key: ReceiverKey) -> Result<Self> {
        manifest.authenticate()?;
        let secret = Zeroizing::new(key.key);
        if secret.len() != 32 {
            return Err(DownloadError::Invalid);
        }
        let id = Uuid::parse_str(&key.transfer_id).map_err(|_| DownloadError::Invalid)?;
        let epoch = Uuid::parse_str(&key.epoch).map_err(|_| DownloadError::Invalid)?;
        let committed = vec![false; manifest.manifest.block_count];
        Ok(Self {
            manifest,
            key: secret,
            id,
            epoch,
            sequence: 0,
            committed,
            pending: None,
            request_number: 0,
            granted: 0,
        })
    }
    pub fn restore(&mut self, directory: &Path, record: &mut Record) -> Result<()> {
        let mut ranges = Vec::new();
        for block in 0..self.committed.len() {
            let offset = block as u64 * BLOCK_BYTES;
            let length = self.manifest.manifest.length(block)?;
            if !record
                .ranges
                .iter()
                .any(|(start, end)| *start <= offset && *end >= offset + length as u64)
            {
                continue;
            }
            let Ok(bytes) = disk::read_range(directory, offset, length) else {
                continue;
            };
            if Sha256::digest(&bytes).as_slice() != self.manifest.hashes[block] {
                continue;
            }
            self.committed[block] = true;
            ranges.push((offset, offset + length as u64));
        }
        record.ranges = ranges;
        record.task.received = record.ranges.iter().map(|(start, end)| end - start).sum();
        disk::persist(directory, record)
    }
    pub fn next(&mut self) -> Result<Option<BlockRequest>> {
        if self.pending.is_some() {
            return Err(DownloadError::Invalid);
        }
        let Some(block) = self.committed.iter().position(|done| !done) else {
            return Ok(None);
        };
        let length = self.manifest.manifest.length(block)?;
        let id = Uuid::new_v4();
        self.pending = Some(Assembly {
            id,
            block,
            bytes: Vec::with_capacity(length),
            length,
        });
        self.granted += length as u64;
        self.request_number += 1;
        Ok(Some(BlockRequest {
            transfer_id: self.id.to_string(),
            epoch: self.epoch.to_string(),
            manifest_id: self.manifest.manifest.manifest_id.clone(),
            request_id: id.to_string(),
            request_number: self.request_number,
            block,
            granted: self.granted,
        }))
    }
    pub fn accept(
        &mut self,
        directory: &Path,
        record: &mut Record,
        bytes: &[u8],
    ) -> Result<Receipt> {
        let plain = self.decode(bytes)?;
        let pending = self.pending.as_mut().ok_or(DownloadError::Invalid)?;
        pending.bytes.extend(plain);
        if pending.bytes.len() != pending.length {
            return Ok(Receipt {
                complete: false,
                received: record.task.received,
            });
        }
        let pending = self.pending.take().ok_or(DownloadError::Invalid)?;
        if Sha256::digest(&pending.bytes).as_slice() != self.manifest.hashes[pending.block] {
            return Err(DownloadError::Integrity);
        }
        disk::write(
            directory,
            record,
            pending.block as u64 * BLOCK_BYTES,
            &pending.bytes,
        )?;
        self.committed[pending.block] = true;
        Ok(Receipt {
            complete: true,
            received: record.task.received,
        })
    }
    fn decode(&mut self, bytes: &[u8]) -> Result<Vec<u8>> {
        if bytes.len() <= HEADER_BYTES + TAG_BYTES
            || bytes.len() > RECORD_BYTES
            || bytes[..8] != [0x52, 0x41, 0x42, 0x31, 1, 1, 0, 72]
        {
            return Err(DownloadError::Invalid);
        }
        let number = |at: usize| {
            u32::from_be_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]])
        };
        let block = number(56) as usize;
        let offset = number(60) as usize;
        let length = number(64) as usize;
        let sequence = number(68);
        let pending = self.pending.as_ref().ok_or(DownloadError::Invalid)?;
        if bytes[8..24] != *self.id.as_bytes()
            || bytes[24..40] != *self.epoch.as_bytes()
            || bytes[40..56] != *pending.id.as_bytes()
            || pending.block != block
            || offset != pending.bytes.len()
            || offset + length > pending.length
            || bytes.len() != HEADER_BYTES + length + TAG_BYTES
        {
            return Err(DownloadError::Invalid);
        }
        if sequence <= self.sequence {
            return Err(DownloadError::Replay);
        }
        let mut nonce = [0; 12];
        nonce[8..].copy_from_slice(&sequence.to_be_bytes());
        let cipher =
            ChaCha20Poly1305::new_from_slice(&self.key).map_err(|_| DownloadError::Invalid)?;
        let plain = cipher
            .decrypt(
                Nonce::from_slice(&nonce),
                Payload {
                    msg: &bytes[HEADER_BYTES..],
                    aad: &bytes[..HEADER_BYTES],
                },
            )
            .map_err(|_| DownloadError::Integrity)?;
        self.sequence = sequence;
        Ok(plain)
    }
}

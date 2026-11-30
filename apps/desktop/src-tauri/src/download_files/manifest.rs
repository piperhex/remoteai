use super::model::{DownloadError, Manifest, ManifestPage, Result, BLOCK_BYTES, MAX_FILE_BYTES};
use sha2::{Digest, Sha256};

pub(super) const HASHES_PER_PAGE: usize = 256;
pub(super) fn digest(value: &str) -> Result<[u8; 32]> {
    if value.len() != 64
        || !value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(DownloadError::Manifest);
    }
    let mut bytes = [0; 32];
    hex::decode_to_slice(value, &mut bytes).map_err(|_| DownloadError::Manifest)?;
    Ok(bytes)
}
impl Manifest {
    pub(super) fn validate(&self) -> Result<()> {
        if self.version != 1
            || self.algorithm != "sha256"
            || self.size > MAX_FILE_BYTES
            || self.block_size != BLOCK_BYTES
            || self.block_count as u64 != self.size.div_ceil(BLOCK_BYTES)
            || self.source_version.len() > 256
        {
            return Err(DownloadError::Manifest);
        }
        digest(&self.manifest_id)?;
        digest(&self.file_hash)?;
        Ok(())
    }
    pub(super) fn length(&self, block: usize) -> Result<usize> {
        if block >= self.block_count {
            return Err(DownloadError::Invalid);
        }
        Ok((self.size - block as u64 * BLOCK_BYTES).min(BLOCK_BYTES) as usize)
    }
}

pub(super) struct ManifestBuilder {
    pub manifest: Manifest,
    pub hashes: Vec<[u8; 32]>,
}
impl ManifestBuilder {
    pub fn new(manifest: Manifest) -> Result<Self> {
        manifest.validate()?;
        Ok(Self {
            manifest,
            hashes: Vec::new(),
        })
    }
    pub fn page(&mut self, page: ManifestPage) -> Result<()> {
        let manifest = &self.manifest;
        let index = self.hashes.len() / HASHES_PER_PAGE;
        let count = (manifest.block_count - self.hashes.len()).min(HASHES_PER_PAGE);
        if count == 0
            || page.page != index
            || page.manifest_id != manifest.manifest_id
            || page.total_pages != manifest.block_count.div_ceil(HASHES_PER_PAGE)
            || page.hashes.len() != count
        {
            return Err(DownloadError::Manifest);
        }
        let hashes: Result<Vec<_>> = page.hashes.iter().map(|hash| digest(hash)).collect();
        self.hashes.extend(hashes?);
        Ok(())
    }
    pub fn authenticate(&self) -> Result<()> {
        let manifest = &self.manifest;
        if self.hashes.len() != manifest.block_count {
            return Err(DownloadError::Manifest);
        }
        let mut hash = Sha256::new();
        hash.update(b"remote-ai:file-manifest:v1:sha256\0");
        hash.update(manifest.size.to_be_bytes());
        hash.update((manifest.block_size as u32).to_be_bytes());
        hash.update((manifest.block_count as u32).to_be_bytes());
        for block in &self.hashes {
            hash.update(block);
        }
        hash.update(digest(&manifest.file_hash)?);
        if hex::encode(hash.finalize()) != manifest.manifest_id {
            return Err(DownloadError::Manifest);
        }
        Ok(())
    }
}

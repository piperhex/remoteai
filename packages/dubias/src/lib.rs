//! Offline-only subset of Dubias. This crate has no HTTP, credential, cache or update API.
//! The caller sends challenges to a chosen model and passes just the generated text back.
#![forbid(unsafe_code)]

mod analysis;
mod challenge;
mod codec;
mod data;
mod error;
mod features;
mod numeric;
mod ranker;
mod rerank;
mod types;

use flate2::read::ZlibDecoder;
use sha2::{Digest, Sha256};
use std::io::Read;

pub use challenge::generate_challenges;
pub use error::Error;
pub use features::parse_numbers;
pub use types::*;

/// Use the same acceptance threshold for live progress and final scoring.
pub fn is_sufficient(count: usize, expected_count: u64) -> bool {
    count as u64 >= features::minimum_numbers(expected_count)
}

const MODELS: &[u8] = include_bytes!("../data/models.json");
const COMPRESSED: &[u8] = include_bytes!("../data/detector.zlib");
const MODELS_DIGEST: &str = "c80540b77f3eb91596292ccb57b5d3f1f7611ff1a15c5ef685cd34001afcb462";
const DETECTOR_DIGEST: &str = "fcb574e118f6ed1a5d60594284125d9fa9c69ff1dc286b7b94fd7bf162646fd2";
const DETECTOR_BYTES: u64 = 12_459_328;

/// Read-only, locally bundled model reference data. Dropping it releases the decoded ranker.
pub struct Detector {
    data: data::ReferenceData,
}

impl Detector {
    /// Verify the embedded bank before spending any model quota.
    pub fn load() -> Result<Self, Error> {
        Self::decode(MODELS, COMPRESSED)
    }

    fn decode(models: &[u8], compressed: &[u8]) -> Result<Self, Error> {
        let invalid = || Error::new("Invalid embedded model fingerprint data");
        if format!("{:x}", Sha256::digest(models)) != MODELS_DIGEST {
            return Err(invalid());
        }
        let mut detector = Vec::with_capacity(DETECTOR_BYTES as usize);
        ZlibDecoder::new(compressed)
            .take(DETECTOR_BYTES + 1)
            .read_to_end(&mut detector)
            .map_err(|_| invalid())?;
        if detector.len() as u64 != DETECTOR_BYTES
            || format!("{:x}", Sha256::digest(&detector)) != DETECTOR_DIGEST
        {
            return Err(invalid());
        }
        let data = data::decode_data(models, &detector, "models.json", "detector.zlib")?;
        Ok(Self { data })
    }

    /// Timestamp identifying the pinned reference bank, independent of the SDK version.
    pub fn built_at(&self) -> &str {
        &self.data.built_at
    }

    /// Rank a round of numeric replies. Strict mode requires all three usable samples.
    pub fn analyze(&self, outputs: &[Output], strict: bool) -> Result<Analysis, Error> {
        analysis::analyze_outputs(outputs, &self.data, strict)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_corrupt_assets_before_scoring() {
        assert!(Detector::decode(b"{}", COMPRESSED).is_err());
        assert!(Detector::decode(MODELS, &COMPRESSED[..128]).is_err());
    }
}

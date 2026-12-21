//! The rich editor needs the original OOXML package, including formatting, formulas and drawings.
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};

fn inspect(bytes: &[u8]) -> Result<bool> {
    let mut archive = open(bytes)?;
    if !bytes.starts_with(b"PK\x03\x04") || archive.offset() != 0 {
        return Err(GuiError::FileRead);
    }
    // Check the real decompressed length and CRC of every entry, including opaque media, before
    // handing a package to the editor or installing an upload. Never extract parts to the filesystem.
    for index in 0..archive.len() {
        let entry = archive.by_index(index).map_err(|_| GuiError::FileRead)?;
        if entry.enclosed_name().is_none()
            || entry.name().contains(['\\', ':'])
            || entry.name().split('/').any(|part| part == "..")
            || entry
                .name()
                .to_ascii_lowercase()
                .ends_with("vbaproject.bin")
        {
            return Err(GuiError::FileRead);
        }
        let expected = entry.size();
        let size = std::io::copy(&mut entry.take(expected + 1), &mut std::io::sink())
            .map_err(|_| GuiError::FileRead)?;
        if size != expected {
            return Err(GuiError::FileRead);
        }
    }
    package::inspect(&mut archive)
}

fn metadata(path: &Path, bytes: &[u8], read_only: bool) -> GuiResponse {
    GuiResponse {
        data: serde_json::json!({
            "path": execution_path(path), "kind": "workbook", "size": bytes.len(),
            "revision": format!("{:x}", Sha256::digest(bytes)), "readOnly": read_only,
            "workbookPackage": true,
        }),
    }
}

pub(super) fn read(path: &Path, bytes: &[u8], readonly: bool) -> Result<GuiResponse> {
    let protected = inspect(bytes)?;
    let mut reply = metadata(path, bytes, protected || readonly);
    reply.data["data"] = STANDARD
        .encode(&bytes[..bytes.len().min(INLINE_BYTES)])
        .into();
    Ok(reply)
}

pub(crate) fn validate_original(path: &Path, revision: &str) -> Result<()> {
    let bytes = file_bytes(path)?;
    if format!("{:x}", Sha256::digest(&bytes)) != revision {
        return Err(GuiError::ProjectFileConflict);
    }
    if fs::metadata(path)
        .map_err(|_| GuiError::FileRead)?
        .permissions()
        .readonly()
        || inspect(&bytes)?
    {
        return Err(GuiError::ProjectFileWrite);
    }
    Ok(())
}

pub(crate) fn validate_saved(path: &Path, staged: &Path) -> Result<GuiResponse> {
    let bytes = file_bytes(staged)?;
    if inspect(&bytes)? {
        return Err(GuiError::ProjectFileWrite);
    }
    Ok(metadata(path, &bytes, false))
}

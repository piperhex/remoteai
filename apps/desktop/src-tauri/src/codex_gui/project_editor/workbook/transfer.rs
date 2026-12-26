//! The rich editor needs the original OOXML package, including formatting, formulas and drawings.
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};

pub(crate) fn inspect(bytes: &[u8]) -> Result<bool> {
    let mut archive = open(bytes)?;
    office::verify(bytes, &mut archive)?;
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

//! Full workbook transfers and legacy cell patches share the same guarded commit path.
use super::office::{self, Archive};
use super::{
    execution_path, locks, resolve, stream, GuiError, GuiResponse, Result, Target, INLINE_BYTES,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    io::{Read, Write},
    path::Path,
};
use zip::{write::SimpleFileOptions, ZipWriter};

mod cells;
mod package;
mod sheet;
mod transfer;
pub(super) use transfer::{inspect, validate_original, validate_saved};

pub(super) const MAX_FILE: u64 = 32 * 1024 * 1024;
const MAX_EXPANDED: u64 = 64 * 1024 * 1024;
const MAX_ENTRIES: usize = 2048;
const MAX_EDITS: usize = 1024;
type Parts = BTreeMap<String, String>;

#[derive(Debug, Deserialize)]
pub(crate) struct Patch {
    #[serde(flatten)]
    target: Target,
    revision: String,
    edits: Vec<Edit>,
}
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Edit {
    sheet: usize,
    address: String,
    kind: ValueKind,
    value: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum ValueKind {
    Text,
    Number,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Sheet {
    name: String,
    #[serde(skip)]
    part: String,
    read_only: bool,
    locked: Vec<String>,
    cells: BTreeMap<String, cells::Cell>,
}
struct Book {
    sheets: Vec<Sheet>,
    strings_part: Option<String>,
    read_only: bool,
}

pub(super) fn is_xlsx(path: &Path) -> bool {
    path.extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("xlsx"))
}

fn file_bytes(path: &Path) -> Result<Vec<u8>> {
    office::file_bytes(path, MAX_FILE)
}

fn open(bytes: &[u8]) -> Result<Archive<'_>> {
    office::open(bytes, MAX_ENTRIES, MAX_EXPANDED)
}

fn document(path: &Path, bytes: &[u8], book: &Book, readonly: bool) -> Result<GuiResponse> {
    let data = serde_json::json!({
        "path": execution_path(path), "kind": "workbook", "size": bytes.len(),
        "revision": format!("{:x}", Sha256::digest(bytes)),
        "readOnly": readonly || book.read_only || book.sheets.iter().all(|sheet| sheet.read_only),
        "sheets": book.sheets,
    });
    if serde_json::to_vec(&data)
        .map_err(|_| GuiError::FileRead)?
        .len()
        > INLINE_BYTES
    {
        return Err(GuiError::FileTooLarge);
    }
    Ok(GuiResponse { data })
}

pub(super) fn read(target: &Target, full: bool) -> Result<GuiResponse> {
    let path = resolve(target)?;
    let _guard = locks::acquire(&path, false)?;
    if !is_xlsx(&path) || resolve(target)? != path {
        return Err(GuiError::ProjectFileConflict);
    }
    let metadata = fs::metadata(&path).map_err(|_| GuiError::FileRead)?;
    let bytes = file_bytes(&path)?;
    let reply = if full {
        transfer::read(&path, &bytes, metadata.permissions().readonly())?
    } else {
        let book = package::load(&mut open(&bytes)?)?;
        document(&path, &bytes, &book, metadata.permissions().readonly())?
    };
    stream::unchanged(&path, &metadata)?;
    Ok(reply)
}

fn rewrite(archive: &mut Archive<'_>, parts: &Parts, file: &mut fs::File) -> Result<()> {
    let mut output = ZipWriter::new(file);
    output.set_raw_comment(archive.comment().to_vec().into_boxed_slice());
    for index in 0..archive.len() {
        // Raw copying preserves compressed payloads but skips CRC checks. Verify every part before committing.
        let verify = archive.by_index(index).map_err(|_| GuiError::FileRead)?;
        let expected = verify.size();
        let size = std::io::copy(&mut verify.take(expected + 1), &mut std::io::sink())
            .map_err(|_| GuiError::FileRead)?;
        if size != expected {
            return Err(GuiError::FileRead);
        }
        let entry = archive.by_index(index).map_err(|_| GuiError::FileRead)?;
        if let Some(xml) = parts.get(entry.name()) {
            let options = SimpleFileOptions::default().compression_method(entry.compression());
            output
                .start_file(entry.name(), options)
                .map_err(|_| GuiError::ProjectFileWrite)?;
            output
                .write_all(xml.as_bytes())
                .map_err(|_| GuiError::ProjectFileWrite)?;
        } else {
            output
                .raw_copy_file(entry)
                .map_err(|_| GuiError::ProjectFileWrite)?;
        }
    }
    output.finish().map_err(|_| GuiError::ProjectFileWrite)?;
    Ok(())
}

pub(super) fn save(patch: Patch) -> Result<GuiResponse> {
    if patch.edits.is_empty()
        || patch.edits.len() > MAX_EDITS
        || patch.target.window.is_some()
        || patch.target.chunk.is_some()
        || patch.edits.iter().map(|e| e.value.len()).sum::<usize>() > INLINE_BYTES
    {
        return Err(GuiError::InvalidRequest);
    }
    let path = resolve(&patch.target)?;
    let _guard = locks::acquire(&path, false)?;
    let permissions = fs::metadata(&path)
        .map_err(|_| GuiError::FileRead)?
        .permissions();
    if permissions.readonly() || !is_xlsx(&path) {
        return Err(GuiError::ProjectFileWrite);
    }
    let bytes = file_bytes(&path)?;
    if format!("{:x}", Sha256::digest(&bytes)) != patch.revision {
        return Err(GuiError::ProjectFileConflict);
    }
    let mut archive = open(&bytes)?;
    let book = package::load(&mut archive)?;
    if book.read_only {
        return Err(GuiError::ProjectFileWrite);
    }
    let changes = package::changes(&mut archive, &book, &patch.edits)?;
    let mut staged = super::replacement::stage(&path)?;
    rewrite(&mut archive, &changes, staged.as_file_mut())?;
    let saved = file_bytes(staged.path())?;
    let checked = package::load(&mut open(&saved)?)?;
    let reply = document(&path, &saved, &checked, false)?;
    super::replacement::Original::new(&patch.target, &path, &patch.revision).replace(staged)?;
    Ok(reply)
}

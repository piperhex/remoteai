//! Only worksheet edits cross the connection. Stage and inspect the complete package before replacing the source.
use super::{
    execution_path, locks, resolve, stream, GuiError, GuiResponse, Result, Target, INLINE_BYTES,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    io::{Cursor, Read, Write},
    path::Path,
};
use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

mod cells;
mod package;
mod sheet;

const MAX_FILE: u64 = 32 * 1024 * 1024;
const MAX_EXPANDED: u64 = 64 * 1024 * 1024;
const MAX_PART: u64 = 8 * 1024 * 1024;
const MAX_ENTRIES: usize = 2048;
const MAX_EDITS: usize = 1024;
type Archive<'a> = ZipArchive<Cursor<&'a [u8]>>;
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
    let file = fs::File::open(path).map_err(|_| GuiError::FileRead)?;
    if file.metadata().map_err(|_| GuiError::FileRead)?.len() > MAX_FILE {
        return Err(GuiError::FileTooLarge);
    }
    let mut bytes = Vec::new();
    file.take(MAX_FILE + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| GuiError::FileRead)?;
    if bytes.len() as u64 > MAX_FILE {
        return Err(GuiError::FileTooLarge);
    }
    Ok(bytes)
}

fn open(bytes: &[u8]) -> Result<Archive<'_>> {
    let archive = ZipArchive::new(Cursor::new(bytes)).map_err(|_| GuiError::FileRead)?;
    if archive.len() > MAX_ENTRIES
        || archive
            .decompressed_size()
            .is_none_or(|size| size > MAX_EXPANDED.into())
    {
        return Err(GuiError::FileTooLarge);
    }
    // The ZIP reader indexes entries by name. Reject ambiguous duplicate names and multipart/ZIP64 packages.
    let end = bytes
        .len()
        .checked_sub(22 + archive.comment().len())
        .ok_or(GuiError::FileRead)?;
    let header = &bytes[end..];
    if !header.starts_with(b"PK\x05\x06\0\0\0\0")
        || usize::from(u16::from_le_bytes([header[10], header[11]])) != archive.len()
        || header[8..10] != header[10..12]
    {
        return Err(GuiError::FileRead);
    }
    Ok(archive)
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

pub(super) fn read(target: &Target) -> Result<GuiResponse> {
    let path = resolve(target)?;
    let _guard = locks::acquire(&path, false)?;
    if !is_xlsx(&path) || resolve(target)? != path {
        return Err(GuiError::ProjectFileConflict);
    }
    let metadata = fs::metadata(&path).map_err(|_| GuiError::FileRead)?;
    let bytes = file_bytes(&path)?;
    let book = package::load(&mut open(&bytes)?)?;
    stream::unchanged(&path, &metadata)?;
    document(&path, &bytes, &book, metadata.permissions().readonly())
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
    let mut staged =
        tempfile::NamedTempFile::new_in(path.parent().ok_or(GuiError::ProjectFileWrite)?)
            .map_err(|_| GuiError::ProjectFileWrite)?;
    rewrite(&mut archive, &changes, staged.as_file_mut())?;
    let saved = file_bytes(staged.path())?;
    let checked = package::load(&mut open(&saved)?)?;
    let reply = document(&path, &saved, &checked, false)?;
    staged
        .as_file()
        .set_permissions(permissions)
        .and_then(|()| staged.as_file().sync_all())
        .map_err(|_| GuiError::ProjectFileWrite)?;
    if resolve(&patch.target)? != path || stream::inspect(&path)?.revision != patch.revision {
        return Err(GuiError::ProjectFileConflict);
    }
    staged
        .persist(path)
        .map_err(|_| GuiError::ProjectFileWrite)?;
    Ok(reply)
}

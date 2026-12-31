//! Shared bounds and structural checks for whole-file Office edits. Only XML parts
//! are decoded. Media and other opaque parts still participate in the integrity check.
use super::{GuiError, Result};
use roxmltree::{Document, ParsingOptions};
use std::{
    fs,
    io::{Cursor, Read},
    path::Path,
};
use zip::ZipArchive;

const MAX_PART: u64 = 8 * 1024 * 1024;
pub(super) type Archive<'a> = ZipArchive<Cursor<&'a [u8]>>;

pub(super) fn file_bytes(path: &Path, limit: u64) -> Result<Vec<u8>> {
    let file = fs::File::open(path).map_err(|_| GuiError::FileRead)?;
    if file.metadata().map_err(|_| GuiError::FileRead)?.len() > limit {
        return Err(GuiError::FileTooLarge);
    }
    let mut bytes = Vec::new();
    file.take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| GuiError::FileRead)?;
    if bytes.len() as u64 > limit {
        return Err(GuiError::FileTooLarge);
    }
    Ok(bytes)
}

pub(super) fn open(bytes: &[u8], entries: usize, expanded: u64) -> Result<Archive<'_>> {
    let archive = ZipArchive::new(Cursor::new(bytes)).map_err(|_| GuiError::FileRead)?;
    if archive.len() > entries
        || archive
            .decompressed_size()
            .is_none_or(|size| size > expanded.into())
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

pub(super) fn verify(bytes: &[u8], archive: &mut Archive<'_>) -> Result<()> {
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
    Ok(())
}

pub(super) fn xml(source: &str) -> Result<Document<'_>> {
    // A legacy encoding can be pure ASCII before an edit. Inserting UTF-8 text would silently change its meaning.
    if let Some(rest) = source
        .trim_start_matches('\u{feff}')
        .strip_prefix("<?xml")
        .filter(|rest| rest.starts_with(char::is_whitespace))
    {
        let declaration = rest.split_once("?>").ok_or(GuiError::FileRead)?.0;
        if let Some((_, encoding)) = declaration.split_once("encoding") {
            let value = encoding
                .trim_start()
                .strip_prefix('=')
                .ok_or(GuiError::FileRead)?
                .trim_start();
            let quote = value
                .chars()
                .next()
                .filter(|c| matches!(c, '\'' | '"'))
                .ok_or(GuiError::FileRead)?;
            let name = value[1..].split_once(quote).ok_or(GuiError::FileRead)?.0;
            if !name.eq_ignore_ascii_case("utf-8") {
                return Err(GuiError::FileRead);
            }
        }
    }
    Document::parse_with_options(
        source,
        ParsingOptions {
            nodes_limit: 160_000,
            ..Default::default()
        },
    )
    .map_err(|_| GuiError::FileRead)
}
pub(super) fn part(archive: &mut Archive<'_>, name: &str) -> Result<String> {
    let zipped = archive.by_name(name).map_err(|_| GuiError::FileRead)?;
    if zipped.size() > MAX_PART {
        return Err(GuiError::FileTooLarge);
    }
    let mut value = String::new();
    zipped
        .take(MAX_PART + 1)
        .read_to_string(&mut value)
        .map_err(|_| GuiError::FileRead)?;
    if value.len() as u64 > MAX_PART {
        return Err(GuiError::FileTooLarge);
    }
    Ok(value)
}

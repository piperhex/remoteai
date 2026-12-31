//! Opt-in PPTX editing. Legacy PowerPoint files, protected documents and older
//! clients retain a read-only source. A file extension never grants write access.
use super::{
    execution_path, locks,
    office::{self, part, xml, Archive},
    resolve, stream, GuiError, GuiResponse, Result, Target, INLINE_BYTES,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::Path,
};

pub(super) const MAX_FILE: u64 = 64 * 1024 * 1024;
const MAX_EXPANDED: u64 = 128 * 1024 * 1024;
const MAX_ENTRIES: usize = 4000;
const TYPES: &str = "http://schemas.openxmlformats.org/package/2006/content-types";
const RELATIONSHIPS: &str = "http://schemas.openxmlformats.org/package/2006/relationships";
const OFFICE: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const STRICT_OFFICE: &str = "http://purl.oclc.org/ooxml/officeDocument/relationships";
const MAIN: &str = "http://schemas.openxmlformats.org/presentationml/2006/main";
const STRICT_MAIN: &str = "http://purl.oclc.org/ooxml/presentationml/main";
const DECK: &str = "ppt/presentation.xml";
const DECK_TYPE: &str =
    "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml";

pub(super) fn is_pptx(path: &Path) -> bool {
    path.extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("pptx"))
}

fn links(source: &str, kind: &str) -> Result<HashMap<String, String>> {
    let doc = xml(source)?;
    let root = doc.root_element();
    if !root.has_tag_name((RELATIONSHIPS, "Relationships")) {
        return Err(GuiError::FileRead);
    }
    let mut found = HashMap::new();
    for node in root
        .children()
        .filter(|node| node.has_tag_name((RELATIONSHIPS, "Relationship")))
    {
        let Some((ns, name)) = node.attribute("Type").and_then(|t| t.rsplit_once('/')) else {
            continue;
        };
        if name != kind || !matches!(ns, OFFICE | STRICT_OFFICE) {
            continue;
        }
        let target = node.attribute("Target").ok_or(GuiError::FileRead)?;
        let id = node.attribute("Id").ok_or(GuiError::FileRead)?;
        if node
            .attribute("TargetMode")
            .is_some_and(|mode| mode != "Internal")
            || target.contains(['\\', ':', '%'])
            || target
                .trim_start_matches('/')
                .split('/')
                .any(|part| matches!(part, "" | "." | ".."))
            || id.is_empty()
            || found.insert(id.to_owned(), target.to_owned()).is_some()
        {
            return Err(GuiError::FileRead);
        }
    }
    Ok(found)
}

fn protected_package(archive: &mut Archive<'_>) -> Result<bool> {
    let types = part(archive, "[Content_Types].xml")?;
    let doc = xml(&types)?;
    let root = doc.root_element();
    if !root.has_tag_name((TYPES, "Types"))
        || !root.children().any(|node| {
            node.has_tag_name((TYPES, "Override"))
                && node.attribute("PartName") == Some("/ppt/presentation.xml")
                && node.attribute("ContentType") == Some(DECK_TYPE)
        })
    {
        return Err(GuiError::FileRead);
    }
    let package = links(&part(archive, "_rels/.rels")?, "officeDocument")?;
    if package.len() != 1
        || !package
            .values()
            .any(|path| path.trim_start_matches('/') == DECK)
    {
        return Err(GuiError::FileRead);
    }
    let protected = root
        .children()
        .filter_map(|node| node.attribute("ContentType"))
        .any(|kind| {
            let kind = kind.to_ascii_lowercase();
            kind.contains("digital-signature")
                || kind.contains("vbaproject")
                || kind.contains("macroenabled")
        });
    Ok(protected
        || archive
            .file_names()
            .any(|name| name.to_ascii_lowercase().starts_with("_xmlsignatures/")))
}

pub(super) fn inspect(bytes: &[u8]) -> Result<bool> {
    let mut archive = office::open(bytes, MAX_ENTRIES, MAX_EXPANDED)?;
    office::verify(bytes, &mut archive)?;
    let protected = protected_package(&mut archive)?;
    let source = part(&mut archive, DECK)?;
    let doc = xml(&source)?;
    let root = doc.root_element();
    let ns = root.tag_name().namespace().ok_or(GuiError::FileRead)?;
    if !matches!(ns, MAIN | STRICT_MAIN) || !root.has_tag_name((ns, "presentation")) {
        return Err(GuiError::FileRead);
    }
    let relations = links(
        &part(&mut archive, "ppt/_rels/presentation.xml.rels")?,
        "slide",
    )?;
    let list = root
        .children()
        .find(|n| n.has_tag_name((ns, "sldIdLst")))
        .ok_or(GuiError::FileRead)?;
    let mut slides = HashSet::new();
    for slide in list.children().filter(|n| n.has_tag_name((ns, "sldId"))) {
        let link = slide
            .attribute((OFFICE, "id"))
            .or_else(|| slide.attribute((STRICT_OFFICE, "id")))
            .and_then(|id| relations.get(id))
            .ok_or(GuiError::FileRead)?;
        let path = link
            .strip_prefix('/')
            .map(str::to_owned)
            .unwrap_or_else(|| format!("ppt/{link}"));
        if !path.starts_with("ppt/slides/") || !slides.insert(path.clone()) {
            return Err(GuiError::FileRead);
        }
        let content = part(&mut archive, &path)?;
        let slide = xml(&content)?;
        let element = slide.root_element();
        if !element.has_tag_name((ns, "sld"))
            || !element.children().any(|n| n.has_tag_name((ns, "cSld")))
        {
            return Err(GuiError::FileRead);
        }
    }
    if slides.is_empty() {
        return Err(GuiError::FileRead);
    }
    Ok(protected
        || root
            .children()
            .any(|n| n.has_tag_name((ns, "modifyVerifier"))))
}

fn metadata(path: &Path, bytes: &[u8], read_only: bool) -> GuiResponse {
    GuiResponse {
        data: serde_json::json!({
            "path": execution_path(path), "kind": "presentation", "size": bytes.len(),
            "revision": format!("{:x}", Sha256::digest(bytes)), "readOnly": read_only,
            "presentationPackage": true,
        }),
    }
}

pub(super) fn read(target: &Target) -> Result<GuiResponse> {
    let path = resolve(target)?;
    let _guard = locks::acquire(&path, false)?;
    if !is_pptx(&path) || resolve(target)? != path {
        return Err(GuiError::ProjectFileConflict);
    }
    let before = fs::metadata(&path).map_err(|_| GuiError::FileRead)?;
    let bytes = office::file_bytes(&path, MAX_FILE)?;
    let protected = inspect(&bytes)?;
    stream::unchanged(&path, &before)?;
    let mut reply = metadata(&path, &bytes, protected || before.permissions().readonly());
    reply.data["data"] = STANDARD
        .encode(&bytes[..bytes.len().min(INLINE_BYTES)])
        .into();
    Ok(reply)
}

pub(super) fn validate_original(path: &Path, revision: &str) -> Result<()> {
    let bytes = office::file_bytes(path, MAX_FILE)?;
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

pub(super) fn validate_saved(path: &Path, staged: &Path) -> Result<GuiResponse> {
    let bytes = office::file_bytes(staged, MAX_FILE)?;
    if inspect(&bytes)? {
        return Err(GuiError::ProjectFileWrite);
    }
    Ok(metadata(path, &bytes, false))
}

#[cfg(test)]
#[path = "presentation_tests.rs"]
mod tests;

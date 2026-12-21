use super::*;
use roxmltree::{Document, Node, ParsingOptions};
use std::collections::HashSet;

pub(super) const MAIN: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG: &str = "http://schemas.openxmlformats.org/package/2006/relationships";
const TYPES: &str = "http://schemas.openxmlformats.org/package/2006/content-types";
const BOOK: &str = "xl/workbook.xml";
const BOOK_TYPE: &str =
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml";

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
pub(super) fn named(node: Node<'_, '_>, name: &str) -> bool {
    node.has_tag_name((MAIN, name))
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

struct Link {
    kind: String,
    path: String,
}
fn links(source: &str, base: &str) -> Result<BTreeMap<String, Link>> {
    let doc = xml(source)?;
    if !doc.root_element().has_tag_name((PKG, "Relationships")) {
        return Err(GuiError::FileRead);
    }
    let mut found = BTreeMap::new();
    for node in doc
        .root_element()
        .children()
        .filter(|n| n.has_tag_name((PKG, "Relationship")))
    {
        if node
            .attribute("TargetMode")
            .is_some_and(|mode| mode != "Internal")
        {
            continue;
        }
        let kind = node.attribute("Type").ok_or(GuiError::FileRead)?;
        let Some(kind) = kind.strip_prefix(REL).and_then(|s| s.strip_prefix('/')) else {
            continue;
        };
        if !["officeDocument", "worksheet", "sharedStrings", "chartsheet"].contains(&kind) {
            continue;
        }
        let to = node.attribute("Target").ok_or(GuiError::FileRead)?;
        let path = to
            .strip_prefix('/')
            .map(str::to_owned)
            .unwrap_or_else(|| format!("{base}{to}"));
        if path.contains(['\\', ':', '%']) || path.split('/').any(|s| matches!(s, "" | ".." | "."))
        {
            return Err(GuiError::FileRead);
        }
        let id = node.attribute("Id").ok_or(GuiError::FileRead)?.to_owned();
        if found
            .insert(
                id,
                Link {
                    kind: kind.into(),
                    path,
                },
            )
            .is_some()
        {
            return Err(GuiError::FileRead);
        }
    }
    Ok(found)
}

fn inspect_package(archive: &mut Archive<'_>) -> Result<bool> {
    let types = part(archive, "[Content_Types].xml")?;
    let doc = xml(&types)?;
    if !doc.root_element().has_tag_name((TYPES, "Types"))
        || !doc.root_element().children().any(|n| {
            n.attribute("PartName") == Some("/xl/workbook.xml")
                && n.attribute("ContentType") == Some(BOOK_TYPE)
        })
    {
        return Err(GuiError::FileRead);
    }
    let root = links(&part(archive, "_rels/.rels")?, "")?;
    if !root
        .values()
        .any(|link| link.kind == "officeDocument" && link.path == BOOK)
    {
        return Err(GuiError::FileRead);
    }
    Ok(doc
        .descendants()
        .filter_map(|n| n.attribute("ContentType"))
        .any(|t| {
            t.contains("digital-signature") || t.contains("vbaProject") || t.contains("revision")
        }))
}

/// Whole-file saves must respect protection even on sheets outside the visible tab strip.
fn protected_sheet(archive: &mut Archive<'_>, path: &str) -> Result<bool> {
    let source = part(archive, path)?;
    let doc = xml(&source)?;
    let root = doc.root_element();
    if !named(root, "worksheet") || !root.children().any(|n| named(n, "sheetData")) {
        return Err(GuiError::FileRead);
    }
    Ok(root.descendants().any(|n| named(n, "sheetProtection")))
}

fn worksheets(
    archive: &mut Archive<'_>,
    list: Node<'_, '_>,
    relations: &BTreeMap<String, Link>,
    full: bool,
) -> Result<(Vec<Sheet>, bool)> {
    let mut read_only = false;
    let mut sheets = Vec::new();
    let mut used = HashSet::new();
    for item in list.children().filter(|n| named(*n, "sheet")) {
        let hidden = item.attribute("state").is_some_and(|s| s != "visible");
        if hidden && !full {
            continue;
        }
        let link = item
            .attribute((REL, "id"))
            .and_then(|id| relations.get(id))
            .ok_or(GuiError::FileRead)?;
        if link.kind == "chartsheet" {
            continue;
        }
        if link.kind != "worksheet" || !used.insert(&link.path) {
            return Err(GuiError::FileRead);
        }
        let name = item.attribute("name").ok_or(GuiError::FileRead)?.to_owned();
        if used.len() > 128 {
            return Err(GuiError::FileTooLarge);
        }
        if full {
            read_only |= protected_sheet(archive, &link.path)?;
        }
        if !hidden {
            sheets.push(Sheet {
                name,
                part: link.path.clone(),
                read_only: false,
                locked: Vec::new(),
                cells: BTreeMap::new(),
            });
        }
    }
    if sheets.is_empty() {
        return Err(GuiError::FileRead);
    }
    Ok((sheets, read_only))
}

fn catalog(archive: &mut Archive<'_>, full: bool) -> Result<Book> {
    let mut read_only = inspect_package(archive)?;
    let source = part(archive, BOOK)?;
    let doc = xml(&source)?;
    let root = doc.root_element();
    if !named(root, "workbook") {
        return Err(GuiError::FileRead);
    }
    read_only |= root.children().any(|n| {
        named(n, "fileSharing")
            || named(n, "workbookProtection")
                && n.attributes()
                    .any(|a| !matches!(a.value(), "0" | "false" | ""))
    });
    let relations = links(&part(archive, "xl/_rels/workbook.xml.rels")?, "xl/")?;
    let strings_part = relations
        .values()
        .find(|r| r.kind == "sharedStrings")
        .map(|r| r.path.clone());
    let list = root
        .children()
        .find(|n| named(*n, "sheets"))
        .ok_or(GuiError::FileRead)?;
    let (sheets, protected) = worksheets(archive, list, &relations, full)?;
    Ok(Book {
        sheets,
        strings_part,
        read_only: read_only || protected,
    })
}

pub(super) fn inspect(archive: &mut Archive<'_>) -> Result<bool> {
    let book = catalog(archive, true)?;
    if let Some(path) = book.strings_part {
        if !named(xml(&part(archive, &path)?)?.root_element(), "sst") {
            return Err(GuiError::FileRead);
        }
    }
    Ok(book.read_only)
}

pub(super) fn load(archive: &mut Archive<'_>) -> Result<Book> {
    let mut book = catalog(archive, false)?;
    let strings = book
        .strings_part
        .as_ref()
        .map(|p| part(archive, p).and_then(|s| cells::strings(&s)))
        .transpose()?
        .unwrap_or_default();
    let mut remaining = INLINE_BYTES;
    book.sheets = book
        .sheets
        .into_iter()
        .map(|sheet| {
            sheet::read(
                &part(archive, &sheet.part)?,
                sheet,
                &strings,
                &mut remaining,
            )
        })
        .collect::<Result<_>>()?;
    Ok(book)
}

pub(super) fn changes(archive: &mut Archive<'_>, book: &Book, edits: &[Edit]) -> Result<Parts> {
    let mut groups = BTreeMap::<usize, Vec<&Edit>>::new();
    for edit in edits {
        groups.entry(edit.sheet).or_default().push(edit);
    }
    let mut result = Parts::new();
    let mut changed_shared = false;
    for (index, edits) in groups {
        let sheet = book
            .sheets
            .get(index)
            .filter(|s| !s.read_only)
            .ok_or(GuiError::ProjectFileWrite)?;
        let source = part(archive, &sheet.part)?;
        let updated = sheet::patch(&source, &edits, sheet, &mut changed_shared)?;
        result.insert(sheet.part.clone(), updated);
    }
    if changed_shared {
        let name = book.strings_part.as_ref().ok_or(GuiError::FileRead)?;
        let mut source = part(archive, name)?;
        let doc = xml(&source)?;
        let mut ranges: Vec<_> = doc
            .root_element()
            .attributes()
            .filter(|a| matches!(a.name(), "count" | "uniqueCount"))
            .map(|a| a.range())
            .collect();
        ranges.sort_by_key(|r| std::cmp::Reverse(r.start));
        for range in ranges {
            source.replace_range(range, "");
        }
        result.insert(name.clone(), source);
    }
    // Excel may have persisted a clean calculation chain. Request recalculation when Excel next opens the file.
    let mut source = part(archive, BOOK)?;
    let doc = xml(&source)?;
    if let Some(calc) = doc.root_element().children().find(|n| named(*n, "calcPr")) {
        if calc.attribute("calcMode") != Some("manual")
            && calc.attribute("fullCalcOnLoad") != Some("1")
        {
            let range = calc
                .attribute_node("fullCalcOnLoad")
                .map(|a| a.range_value());
            let start = calc.range().start
                + 1
                + source[calc.range()][1..]
                    .find([' ', '\t', '\n', '\r', '/', '>'])
                    .ok_or(GuiError::FileRead)?;
            if let Some(range) = range {
                source.replace_range(range, "1");
            } else {
                source.insert_str(start, " fullCalcOnLoad=\"1\"");
            }
            result.insert(BOOK.into(), source);
        }
    }
    Ok(result)
}

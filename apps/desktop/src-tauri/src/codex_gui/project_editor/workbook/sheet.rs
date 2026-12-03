use super::*;
use package::{named, xml, MAIN};
use roxmltree::Node;
use std::ops::Range;

type Position = (u32, u32);
type Bounds = (Position, Position);
type Splice = (Range<usize>, String);

fn position(address: &str) -> Result<Position> {
    let split = address
        .find(|c: char| !c.is_ascii_uppercase())
        .ok_or(GuiError::FileRead)?;
    let (letters, digits) = address.split_at(split);
    if !(1..=3).contains(&letters.len())
        || digits.starts_with('0')
        || !digits.bytes().all(|b| b.is_ascii_digit())
    {
        return Err(GuiError::FileRead);
    }
    let col = letters
        .bytes()
        .fold(0, |n, b| n * 26 + u32::from(b - b'A' + 1));
    let row = digits.parse::<u32>().map_err(|_| GuiError::FileRead)?;
    if !(1..=1_048_576).contains(&row) || col > 16_384 {
        return Err(GuiError::FileRead);
    }
    Ok((row, col))
}
fn address((row, mut col): Position) -> String {
    let mut letters = Vec::new();
    while col > 0 {
        col -= 1;
        letters.push(b'A' + (col % 26) as u8);
        col /= 26;
    }
    format!(
        "{}{row}",
        letters
            .into_iter()
            .rev()
            .map(char::from)
            .collect::<String>()
    )
}
fn bounds(range: &str) -> Result<Bounds> {
    let (a, b) = range.split_once(':').unwrap_or((range, range));
    let (a, b) = (position(a)?, position(b)?);
    if a.0 > b.0 || a.1 > b.1 {
        return Err(GuiError::FileRead);
    }
    Ok((a, b))
}
fn contains((low, high): Bounds, (r, c): Position) -> bool {
    (low.0..=high.0).contains(&r) && (low.1..=high.1).contains(&c)
}

pub(super) fn read(
    source: &str,
    mut sheet: Sheet,
    strings: &[(String, bool)],
    remaining: &mut usize,
) -> Result<Sheet> {
    let doc = xml(source)?;
    let root = doc.root_element();
    if !named(root, "worksheet") {
        return Err(GuiError::FileRead);
    }
    for node in root.descendants().filter(Node::is_element) {
        if named(node, "sheetProtection")
            || named(node, "tableParts")
            || named(node, "pivotTableParts")
            || named(node, "extLst")
            || node.tag_name().name() == "AlternateContent"
        {
            sheet.read_only = true;
        }
        if named(node, "mergeCell") || named(node, "f") && node.has_attribute("ref") {
            let range = node.attribute("ref").ok_or(GuiError::FileRead)?;
            bounds(range)?;
            *remaining = remaining
                .checked_sub(range.len() + 4)
                .ok_or(GuiError::FileTooLarge)?;
            sheet.locked.push(range.to_owned());
        }
    }
    let data = root
        .children()
        .find(|n| named(*n, "sheetData"))
        .ok_or(GuiError::FileRead)?;
    let mut last_row = 0;
    for row in data.children().filter(|n| named(*n, "row")) {
        let index = row_number(row)?;
        if index <= last_row {
            return Err(GuiError::FileRead);
        }
        last_row = index;
        let mut last_col = 0;
        for node in row.children().filter(|n| named(*n, "c")) {
            let key = node.attribute("r").ok_or(GuiError::FileRead)?;
            let (r, c) = position(key)?;
            if r != index || c <= last_col {
                return Err(GuiError::FileRead);
            }
            last_col = c;
            let cell = cells::cell(node, strings)?;
            *remaining = remaining
                .checked_sub(cell.value.len() + key.len() + 24)
                .ok_or(GuiError::FileTooLarge)?;
            sheet.cells.insert(key.into(), cell);
        }
    }
    Ok(sheet)
}

fn row_number(row: Node<'_, '_>) -> Result<u32> {
    row.attribute("r")
        .and_then(|n| n.parse::<u32>().ok())
        .filter(|n| (1..=1_048_576).contains(n))
        .ok_or(GuiError::FileRead)
}

fn append(source: &str, parent: Node<'_, '_>, value: String) -> Result<Splice> {
    let range = parent.range();
    let original = &source[range.clone()];
    if original.ends_with("/>") {
        let end = original[1..]
            .find([' ', '\t', '\r', '\n', '/', '>'])
            .ok_or(GuiError::FileRead)?
            + 1;
        return Ok((
            range.end - 2..range.end,
            format!(">{value}</{}>", &original[1..end]),
        ));
    }
    let offset = range.start + original.rfind("</").ok_or(GuiError::FileRead)?;
    Ok((offset..offset, value))
}

fn patch_row(
    source: &str,
    row: Node<'_, '_>,
    edits: &BTreeMap<u32, &Edit>,
    changes: &mut Vec<Splice>,
) -> Result<()> {
    let mut pending = edits.iter().peekable();
    let mut inserted = false;
    for node in row.children().filter(Node::is_element) {
        let col = if named(node, "c") {
            position(node.attribute("r").ok_or(GuiError::FileRead)?)?.1
        } else {
            u32::MAX
        };
        let mut before = String::new();
        while let Some((&c, e)) = pending.next_if(|(c, _)| **c <= col) {
            if c == col {
                let replacement = cells::replacement(e, Some(node))?;
                let numeric = e.kind == ValueKind::Number
                    && !e.value.is_empty()
                    && node.attribute("t").unwrap_or("n") == "n";
                let cached = node
                    .children()
                    .find(|n| named(*n, "v"))
                    .and_then(|n| n.first_child());
                if let Some(text) = cached.filter(|n| numeric && n.is_text()) {
                    changes.push((text.range(), e.value.clone()));
                } else {
                    before.push_str(&replacement);
                    changes.push((node.range(), std::mem::take(&mut before)));
                }
            } else {
                before.push_str(&cells::replacement(e, None)?);
                inserted = true;
            }
        }
        if !before.is_empty() {
            let start = node.range().start;
            changes.push((start..start, before));
        }
    }
    let mut tail = String::new();
    for (_, e) in pending {
        tail.push_str(&cells::replacement(e, None)?);
    }
    if !tail.is_empty() {
        changes.push(append(source, row, tail)?);
        inserted = true;
    }
    if inserted {
        if let Some(spans) = row.attribute_node("spans") {
            changes.push((spans.range(), String::new()));
        }
    }
    Ok(())
}

type Rows<'a> = BTreeMap<u32, BTreeMap<u32, &'a Edit>>;
fn new_row(number: u32, edits: &BTreeMap<u32, &Edit>) -> Result<String> {
    let mut out = format!("<row xmlns=\"{MAIN}\" r=\"{number}\">");
    for edit in edits.values() {
        out.push_str(&cells::replacement(edit, None)?);
    }
    out.push_str("</row>");
    Ok(out)
}
fn change_rows(
    source: &str,
    data: Node<'_, '_>,
    rows: &Rows<'_>,
    changes: &mut Vec<Splice>,
) -> Result<()> {
    let mut pending = rows.iter().peekable();
    for row in data.children().filter(|n| named(*n, "row")) {
        let index = row_number(row)?;
        let mut before = String::new();
        while let Some((&r, edits)) = pending.next_if(|(r, _)| **r <= index) {
            if r == index {
                patch_row(source, row, edits, changes)?;
            } else {
                before.push_str(&new_row(r, edits)?);
            }
        }
        if !before.is_empty() {
            let at = row.range().start;
            changes.push((at..at, before));
        }
    }
    let mut tail = String::new();
    for (&r, edits) in pending {
        tail.push_str(&new_row(r, edits)?);
    }
    if !tail.is_empty() {
        changes.push(append(source, data, tail)?);
    }
    Ok(())
}

pub(super) fn patch(
    source: &str,
    edits: &[&Edit],
    sheet: &Sheet,
    changed_shared: &mut bool,
) -> Result<String> {
    let doc = xml(source)?;
    let root = doc.root_element();
    let data = root
        .children()
        .find(|n| named(*n, "sheetData"))
        .ok_or(GuiError::FileRead)?;
    let locked = sheet
        .locked
        .iter()
        .map(|range| bounds(range))
        .collect::<Result<Vec<_>>>()?;
    let mut rows = Rows::new();
    for edit in edits {
        let (r, c) = position(&edit.address)?;
        if locked.iter().any(|area| contains(*area, (r, c)))
            || sheet
                .cells
                .get(&edit.address)
                .is_some_and(|cell| cell.read_only)
            || rows.entry(r).or_default().insert(c, edit).is_some()
        {
            return Err(GuiError::ProjectFileWrite);
        }
    }
    *changed_shared |= data.descendants().any(|n| {
        named(n, "c")
            && n.attribute("t") == Some("s")
            && n.attribute("r")
                .and_then(|s| position(s).ok())
                .is_some_and(|(r, c)| rows.get(&r).is_some_and(|v| v.contains_key(&c)))
    });
    let mut changes = Vec::new();
    change_rows(source, data, &rows, &mut changes)?;
    if let Some(attr) = root
        .children()
        .find(|n| named(*n, "dimension"))
        .and_then(|n| n.attribute_node("ref"))
    {
        let (mut low, mut high) = bounds(attr.value())?;
        for (&r, cols) in &rows {
            for &c in cols.keys() {
                low = (low.0.min(r), low.1.min(c));
                high = (high.0.max(r), high.1.max(c));
            }
        }
        if (low, high) != bounds(attr.value())? {
            changes.push((
                attr.range_value(),
                format!("{}:{}", address(low), address(high)),
            ));
        }
    }
    apply_changes(source, changes)
}

fn apply_changes(source: &str, mut changes: Vec<Splice>) -> Result<String> {
    changes.sort_by_key(|(r, _)| (r.start, r.end));
    let mut cursor = 0;
    let mut updated = String::with_capacity(source.len());
    for (range, value) in changes {
        updated.push_str(
            source
                .get(cursor..range.start)
                .ok_or(GuiError::ProjectFileWrite)?,
        );
        updated.push_str(&value);
        cursor = range.end;
    }
    updated.push_str(&source[cursor..]);
    Ok(updated)
}

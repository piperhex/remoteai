use super::*;
use package::{named, xml, MAIN};
use roxmltree::Node;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Cell {
    pub(super) value: String,
    kind: ValueKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    formula: Option<String>,
    pub(super) read_only: bool,
}

fn rich(node: Node<'_, '_>) -> (String, bool) {
    let mut value = String::new();
    let mut plain = true;
    for child in node.children().filter(Node::is_element) {
        if named(child, "t") {
            value.push_str(child.text().unwrap_or(""));
        } else {
            plain = false;
            if named(child, "r") {
                for text in child.children().filter(|n| named(*n, "t")) {
                    value.push_str(text.text().unwrap_or(""));
                }
            }
        }
    }
    // Escaped UTF-16 sequences require SpreadsheetML decoding in addition to XML unescaping.
    (decode_text(&value), plain)
}
fn escaped(input: &[u8]) -> Option<u16> {
    let token = input.get(..7)?;
    if !token.starts_with(b"_x") || token[6] != b'_' {
        return None;
    }
    u16::from_str_radix(std::str::from_utf8(&token[2..6]).ok()?, 16).ok()
}
fn decode_text(value: &str) -> String {
    if !value.contains("_x") {
        return value.into();
    }
    let mut units = Vec::new();
    let mut rest = value;
    while !rest.is_empty() {
        if let Some(unit) = escaped(rest.as_bytes()) {
            units.push(unit);
            rest = &rest[7..];
        } else {
            let ch = rest.chars().next().unwrap();
            units.extend_from_slice(ch.encode_utf16(&mut [0; 2]));
            rest = &rest[ch.len_utf8()..];
        }
    }
    String::from_utf16_lossy(&units)
}
pub(super) fn strings(source: &str) -> Result<Vec<(String, bool)>> {
    let doc = xml(source)?;
    if !named(doc.root_element(), "sst") {
        return Err(GuiError::FileRead);
    }
    Ok(doc
        .root_element()
        .children()
        .filter(|n| named(*n, "si"))
        .map(rich)
        .collect())
}

pub(super) fn cell(node: Node<'_, '_>, strings: &[(String, bool)]) -> Result<Cell> {
    let ty = node.attribute("t").unwrap_or("n");
    let cached = node
        .children()
        .find(|n| named(*n, "v"))
        .and_then(|n| n.text())
        .unwrap_or("");
    let (value, plain) = match ty {
        "s" => strings
            .get(cached.parse::<usize>().map_err(|_| GuiError::FileRead)?)
            .ok_or(GuiError::FileRead)?
            .clone(),
        "inlineStr" => node
            .children()
            .find(|n| named(*n, "is"))
            .map(rich)
            .unwrap_or_default(),
        _ => (cached.into(), ty == "n"),
    };
    let formula = node
        .children()
        .find(|n| named(*n, "f"))
        .map(|n| n.text().unwrap_or("").to_owned());
    let ordinary = node
        .attributes()
        .all(|a| a.namespace().is_none() && matches!(a.name(), "s" | "t" | "r"))
        && node
            .children()
            .filter(Node::is_element)
            .all(|n| named(n, "v") || named(n, "is"))
        && node.attribute("s").is_none_or(|s| s.parse::<u32>().is_ok());
    Ok(Cell {
        value,
        kind: if ty == "n" {
            ValueKind::Number
        } else {
            ValueKind::Text
        },
        read_only: !ordinary || !plain || formula.is_some(),
        formula,
    })
}

fn encode(value: &str) -> Result<String> {
    if value.encode_utf16().count() > 32_767 {
        return Err(GuiError::InvalidRequest);
    }
    let mut out = String::new();
    for (i, ch) in value.char_indices() {
        match ch {
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '&' => out.push_str("&amp;"),
            '\r' => out.push_str("&#13;"),
            '_' if escaped(&value.as_bytes()[i..]).is_some() => out.push_str("_x005F_"),
            '\n' | '\t' => out.push(ch),
            '\0'..='\u{1f}' | '\u{fffe}' | '\u{ffff}' => return Err(GuiError::InvalidRequest),
            _ => out.push(ch),
        }
    }
    Ok(out)
}

pub(super) fn replacement(edit: &Edit, old: Option<Node<'_, '_>>) -> Result<String> {
    let style = old
        .and_then(|n| n.attribute("s"))
        .map(|s| s.parse::<u32>())
        .transpose()
        .map_err(|_| GuiError::ProjectFileWrite)?
        .map(|s| format!(" s=\"{s}\""))
        .unwrap_or_default();
    let body = match edit.kind {
        ValueKind::Text => format!(
            " t=\"inlineStr\"><is><t xml:space=\"preserve\">{}</t></is></c>",
            encode(&edit.value)?
        ),
        ValueKind::Number if edit.value.is_empty() => "/>".into(),
        ValueKind::Number => {
            if !edit.value.parse::<f64>().is_ok_and(f64::is_finite)
                || !edit
                    .value
                    .bytes()
                    .all(|b| b.is_ascii_digit() || b".+-eE".contains(&b))
            {
                return Err(GuiError::InvalidRequest);
            }
            format!("><v>{}</v></c>", edit.value)
        }
    };
    Ok(format!(
        "<c xmlns=\"{MAIN}\" r=\"{}\"{style}{body}",
        edit.address
    ))
}

//! File tools share the project editor's path checks, revision checks and atomic saves.
use super::{resolve, save, snapshot, Document, GuiError, Result, Save, Target};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    io::Write,
    path::{Component, Path},
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Directory {
    #[serde(default)]
    path: String,
    #[serde(default)]
    offset: usize,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct File {
    path: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WriteFile {
    path: String,
    text: String,
    revision: Option<String>,
    old_text: Option<String>,
}

pub(crate) fn call(cwd: &str, name: &str, arguments: Value) -> std::result::Result<Value, String> {
    request(cwd, name, arguments).map_err(|error| error.to_string())
}

fn request(cwd: &str, name: &str, arguments: Value) -> Result<Value> {
    super::super::local_file::validate(cwd)?;
    let parse = |_| GuiError::InvalidRequest;
    match name {
        "project_list" => list(cwd, serde_json::from_value(arguments).map_err(parse)?),
        "project_read" => {
            let input: File = serde_json::from_value(arguments).map_err(parse)?;
            let path = resolve(&target(cwd, input.path)?)?;
            let document = snapshot(&path)?;
            if document.kind != "text" || document.chunked {
                return Err(GuiError::FileRead);
            }
            serde_json::to_value(document).map_err(parse)
        }
        "project_edit" | "project_write" => {
            let input: WriteFile = serde_json::from_value(arguments).map_err(parse)?;
            if (name == "project_edit") != input.old_text.is_some() {
                return Err(GuiError::InvalidRequest);
            }
            let saved = write(cwd, input)?;
            Ok(json!({"path":saved.path, "revision":saved.revision, "size":saved.size}))
        }
        _ => Err(GuiError::InvalidRequest),
    }
}

fn list(cwd: &str, input: Directory) -> Result<Value> {
    const PAGE: usize = 200;
    if !input.path.is_empty() {
        super::super::local_file::validate(&input.path)?;
    }
    let root = Path::new(cwd);
    let path = root.join(input.path);
    let mut value = super::super::project_files::browse(root, &path.to_string_lossy(), false)?;
    let entries = value["entries"]
        .as_array_mut()
        .ok_or(GuiError::ProjectFiles)?;
    let end = entries.len().min(input.offset.saturating_add(PAGE));
    let more = end < entries.len();
    entries.truncate(end);
    entries.drain(..input.offset.min(end));
    value["nextOffset"] = if more { json!(end) } else { Value::Null };
    value["truncated"] = json!(more);
    value["platform"] = json!(std::env::consts::OS);
    value["cwd"] = json!(cwd);
    Ok(value)
}

fn target(cwd: &str, path: String) -> Result<Target> {
    if path.is_empty()
        || path.len() > 4096
        || path.chars().any(char::is_control)
        || Path::new(&path)
            .components()
            .any(|part| matches!(part, Component::ParentDir))
    {
        return Err(GuiError::InvalidRequest);
    }
    Ok(Target {
        cwd: cwd.to_owned(),
        path,
        chunk: None,
        window: None,
    })
}

fn write(cwd: &str, input: WriteFile) -> Result<Document> {
    let target = target(cwd, input.path)?;
    if input.text.len() > super::INLINE_BYTES || input.text.contains('\0') {
        return Err(GuiError::InvalidRequest);
    }
    let Some(revision) = input.revision else {
        if input.old_text.is_some() {
            return Err(GuiError::InvalidRequest);
        }
        return create(&target, &input.text);
    };
    let text = match input.old_text {
        None => input.text,
        Some(old) => {
            let current = snapshot(&resolve(&target)?)?;
            let text = current.text.ok_or(GuiError::FileRead)?;
            if old.is_empty()
                || current.revision != revision
                || text.match_indices(&old).take(2).count() != 1
            {
                return Err(GuiError::ProjectFileConflict);
            }
            text.replacen(&old, &input.text, 1)
        }
    };
    save(Save {
        target,
        text: Some(text),
        revision,
        upload: None,
    })
}

fn create(target: &Target, text: &str) -> Result<Document> {
    use super::super::project_entries::paths;
    let root = paths::root(&target.cwd).map_err(GuiError::ProjectEntry)?;
    let _guard = super::locks::acquire(&root, true)?;
    let path = Path::new(&target.cwd).join(&target.path);
    let parent = path.parent().ok_or(GuiError::ProjectFiles)?;
    let parent =
        paths::resolve(&root, &parent.to_string_lossy()).map_err(GuiError::ProjectEntry)?;
    let name = path
        .file_name()
        .and_then(|value| value.to_str())
        .ok_or(GuiError::ProjectFiles)?;
    let path = paths::child(&parent, name).map_err(GuiError::ProjectEntry)?;
    if super::is_read_only_document(&path)
        || super::image_mime(&path).is_some()
        || super::workbook::is_xlsx(&path)
    {
        return Err(GuiError::ProjectFileWrite);
    }
    let mut staged =
        tempfile::NamedTempFile::new_in(&parent).map_err(|_| GuiError::ProjectFileWrite)?;
    staged
        .write_all(text.as_bytes())
        .map_err(|_| GuiError::ProjectFileWrite)?;
    let mut document = snapshot(staged.path())?;
    if parent.canonicalize().ok().as_ref() != Some(&parent) || !parent.starts_with(&root) {
        return Err(GuiError::ProjectFiles);
    }
    staged
        .persist_noclobber(&path)
        .map_err(|_| GuiError::ProjectFileConflict)?;
    document.path = super::execution_path(&path);
    Ok(document)
}

#[cfg(test)]
mod tests;

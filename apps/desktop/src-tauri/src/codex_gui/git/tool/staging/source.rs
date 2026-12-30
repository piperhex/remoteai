//! Source jumps from the Git editor reuse the project editor's revision checks and atomic save.
use super::{changes::Change, file_actions, GitError, Response, Result};
use crate::codex_gui::{error::GuiError, platform::execution_path, project_editor};
use serde_json::json;
use std::{fs, path::Path};

const MAX_TEXT: u64 = 256 * 1024;
const UNSUPPORTED: GitError = GitError::Staging("client.gitStaging.sourceUnavailable");

pub(super) fn can_edit(root: &Path, file: &Change) -> bool {
    !file.submodule && regular_file(root, &file.path)
}

fn regular_file(root: &Path, path: &str) -> bool {
    file_actions::validate_file(root, path).is_ok()
        && fs::symlink_metadata(root.join(path)).is_ok_and(|meta| {
            meta.is_file() && !meta.file_type().is_symlink() && meta.len() <= MAX_TEXT
        })
}

fn editor_error(error: GuiError) -> GitError {
    match error {
        GuiError::ProjectFileConflict => GitError::Changed,
        GuiError::FileBusy => GitError::Locked,
        _ => UNSUPPORTED,
    }
}

pub(super) fn read(root: &Path, file: &Change) -> Result<Response> {
    if !can_edit(root, file) {
        return Err(UNSUPPORTED);
    }
    let request = serde_json::from_value(json!({
        "cwd": execution_path(root), "path": file.path,
    }))
    .map_err(|_| GitError::File)?;
    let data = tauri::async_runtime::block_on(project_editor::read(request))
        .map_err(editor_error)?
        .data;
    let text = data["text"].as_str().ok_or(UNSUPPORTED)?.to_owned();
    let revision = data["revision"].as_str().ok_or(UNSUPPORTED)?.to_owned();
    Ok(Response::Source {
        text,
        revision,
        read_only: data["readOnly"].as_bool().unwrap_or(true),
    })
}

pub(super) fn save(root: &Path, path: &str, text: String, revision: String) -> Result<String> {
    if !regular_file(root, path) || text.len() > MAX_TEXT as usize || text.contains('\0') {
        return Err(UNSUPPORTED);
    }
    let request = serde_json::from_value(json!({
        "cwd": execution_path(root), "path": path, "text": text, "revision": revision,
    }))
    .map_err(|_| GitError::File)?;
    let saved =
        tauri::async_runtime::block_on(project_editor::write(request)).map_err(editor_error)?;
    saved.data["revision"]
        .as_str()
        .map(str::to_owned)
        .ok_or(UNSUPPORTED)
}

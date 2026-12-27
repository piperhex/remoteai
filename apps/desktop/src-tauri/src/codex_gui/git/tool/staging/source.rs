//! Source jumps from the Git editor reuse the project editor's revision checks and atomic save.
use super::{changes::Change, file_actions, GitError, Response, Result};
use crate::codex_gui::{error::GuiError, platform::execution_path, project_editor};
use serde_json::json;
use std::{fs, path::Path};

const MAX_TEXT: u64 = 256 * 1024;
const UNSUPPORTED: GitError = GitError::Staging("client.gitStaging.sourceUnavailable");

pub(super) fn can_edit(root: &Path, file: &Change) -> bool {
    !file.submodule
        && file_actions::validate_file(root, &file.path).is_ok()
        && fs::symlink_metadata(root.join(&file.path)).is_ok_and(|meta| {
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

pub(super) fn save(root: &Path, file: &Change, text: String, revision: String) -> Result<Response> {
    if !can_edit(root, file) || text.len() > MAX_TEXT as usize || text.contains('\0') {
        return Err(UNSUPPORTED);
    }
    let request = serde_json::from_value(json!({
        "cwd": execution_path(root), "path": file.path, "text": text, "revision": revision,
    }))
    .map_err(|_| GitError::File)?;
    tauri::async_runtime::block_on(project_editor::write(request)).map_err(editor_error)?;
    Ok(Response::Done)
}

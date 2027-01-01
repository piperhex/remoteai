//! Read-only annotations for a validated, revision-matched text snapshot.
#[cfg(test)]
use super::revision;
use super::{resolve, GuiError, GuiResponse, Target};
use crate::codex_gui::git::{
    self,
    blame::{self, Annotations, Source},
};
use serde::{Deserialize, Serialize};
use std::{path::Path, process::Stdio};

#[derive(Debug, Deserialize)]
pub(crate) struct Request {
    #[serde(flatten)]
    target: Target,
    revision: String,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Status {
    Ready,
    NotRepository,
    Untracked,
    Changed,
    Unavailable,
}

#[derive(Debug, Serialize)]
struct Response {
    status: Status,
    revision: String,
    #[serde(flatten)]
    annotations: Annotations,
}

impl Response {
    fn empty(status: Status, revision: String) -> Self {
        Self {
            status,
            revision,
            annotations: Annotations::default(),
        }
    }
}

pub(in crate::codex_gui) async fn read(request: Request) -> super::Result<GuiResponse> {
    tauri::async_runtime::spawn_blocking(move || {
        let result = snapshot(request)?;
        Ok(GuiResponse {
            data: serde_json::to_value(result).map_err(|_| GuiError::InvalidRequest)?,
        })
    })
    .await
    .map_err(|_| GuiError::FileRead)?
}

fn snapshot(request: Request) -> super::Result<Response> {
    let path = resolve(&request.target)?;
    let document = {
        let _guard = super::locks::acquire(&path, false)?;
        if resolve(&request.target)? != path {
            return Err(GuiError::ProjectFileConflict);
        }
        super::snapshot(&path)?
    };
    if document.kind != "text" {
        return Err(GuiError::TextPreview);
    }
    let version = document.revision;
    if version != request.revision {
        return Ok(Response::empty(Status::Changed, version));
    }
    // Use the file's parent to discover nested repositories, submodules and linked worktrees.
    let parent = path.parent().ok_or(GuiError::ProjectFiles)?;
    let status = repository_status(parent, &path);
    if status != Status::Ready {
        return Ok(Response::empty(status, version));
    }
    let name = Path::new(path.file_name().ok_or(GuiError::ProjectFiles)?);
    let result = if let Some(window) = request.target.window.as_ref() {
        let (contents, first, count) = super::windows::blame_source(&path, window, &version)?;
        if count == 0 {
            return Ok(Response::empty(Status::Ready, version));
        }
        blame::read(
            parent,
            name,
            Source::Snapshot(contents.path(), None),
            Some((first, count)),
        )
    } else if let Some(text) = document.text {
        blame::annotate(parent, name, None, text.as_bytes())
    } else {
        return Ok(Response::empty(Status::Unavailable, version));
    };
    match result {
        Ok(annotations) => Ok(Response {
            status: Status::Ready,
            revision: version,
            annotations,
        }),
        Err(_) => Ok(Response::empty(Status::Unavailable, version)),
    }
}

fn repository_status(parent: &Path, path: &Path) -> Status {
    let mut command = git::command(parent);
    let result = command
        .args(["rev-parse", "--is-inside-work-tree"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output();
    let Ok(result) = result else {
        return Status::Unavailable;
    };
    if !result.status.success() || result.stdout != b"true\n" {
        return Status::NotRepository;
    }
    let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
        return Status::Unavailable;
    };
    match git::command(parent)
        .args(["cat-file", "-e", &format!("HEAD:./{name}")])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
    {
        Ok(status) if status.success() => Status::Ready,
        Ok(_) => Status::Untracked,
        Err(_) => Status::Unavailable,
    }
}

#[cfg(test)]
mod tests;

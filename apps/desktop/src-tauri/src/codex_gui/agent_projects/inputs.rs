//! Resolve file references on the selected computer, even if its OS differs from the agent's OS.
use super::{project, GuiError, GuiRequest, Result};
use crate::codex_gui::prompt::{AttachmentInput, AttachmentKind, SkillInput};

pub(super) fn prepare(request: &mut GuiRequest, key: &str) -> Result<()> {
    match request {
        GuiRequest::Send {
            skills,
            attachments,
            ..
        }
        | GuiRequest::Steer {
            skills,
            attachments,
            ..
        } => qualify(key, skills, attachments),
        GuiRequest::SendBatch { messages, .. } => {
            for message in messages {
                qualify(key, &message.skills, &mut message.attachments)?;
            }
            Ok(())
        }
        _ => Ok(()),
    }
}

fn qualify(key: &str, skills: &[SkillInput], items: &mut [AttachmentInput]) -> Result<()> {
    if !skills.is_empty() {
        return Err(GuiError::ProjectInput);
    }
    for item in items {
        if item.data.is_some() || item.discovery.is_some() {
            return Err(GuiError::ProjectInput);
        }
        item.kind = match item.kind {
            AttachmentKind::Conversation => continue,
            AttachmentKind::File => AttachmentKind::ProjectFile,
            AttachmentKind::Folder => AttachmentKind::ProjectFolder,
            _ => return Err(GuiError::ProjectInput),
        };
        item.path = relative(key, &item.path)?;
    }
    Ok(())
}

pub(super) fn relative(key: &str, selected: &str) -> Result<String> {
    let (id, cwd) = project::split(key).map_err(|_| GuiError::ProjectComputer)?;
    let (device, file) = project::split(selected).map_err(|_| GuiError::ProjectInput)?;
    let windows = cwd.as_bytes().get(1) == Some(&b':');
    if id != device || windows != (file.as_bytes().get(1) == Some(&b':')) {
        return Err(GuiError::ProjectInput);
    }
    let separator = |c| c == '/' || (windows && c == '\\');
    let mut parts = file.split(separator).filter(|part| !part.is_empty());
    for expected in cwd.split(separator).filter(|part| !part.is_empty()) {
        let actual = parts.next().ok_or(GuiError::ProjectInput)?;
        if actual != expected && !(windows && actual.to_lowercase() == expected.to_lowercase()) {
            return Err(GuiError::ProjectInput);
        }
    }
    let relative = parts.collect::<Vec<_>>().join("/");
    Ok(if relative.is_empty() {
        ".".to_owned()
    } else {
        relative
    })
}

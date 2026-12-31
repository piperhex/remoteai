use super::{bounded, Error, Result};
use crate::codex_gui::{upload_policy::TransferMode, AttachmentInput};
use serde::{Deserialize, Serialize};

/// Ordinary sends and edited messages share the same upload, reference and device policies.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Message {
    id: String,
    text: String,
    message_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    context: Option<String>,
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    pub(super) reference_context: Option<String>,
    // A device target persists through a queue, whereas an engine handoff is single-use.
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    pub(super) phone_context: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    revision: Option<u32>,
    model: Option<String>,
    effort: Option<String>,
    #[serde(default)]
    images: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    attachments: Vec<AttachmentInput>,
    #[serde(default, skip_serializing)]
    transfer_mode: TransferMode,
}

impl Message {
    pub(super) fn validate(&self, target: Option<&str>) -> Result<()> {
        bounded(&self.id, 200)?;
        bounded(&self.message_id, 200)?;
        if let Some(target) = target {
            bounded(target, 200)?;
            if target == self.message_id || self.text.trim().is_empty() {
                return Err(Error::Invalid);
            }
        }
        validate_images(&self.images)?;
        if let Some(context) = &self.context {
            bounded(context, 128_000)?;
        }
        if self.text.len() > 1_000_000
            || self.text.contains('\0')
            || self.attachments.len() > 32
            || (self.text.trim().is_empty()
                && self.images.is_empty()
                && self.attachments.is_empty())
        {
            return Err(Error::Invalid);
        }
        if let Some(model) = &self.model {
            bounded(model, 300)?;
        }
        if let Some(effort) = &self.effort {
            bounded(effort, 50)?;
        }
        Ok(())
    }

    pub(super) fn prepare_files(&mut self, app: &tauri::AppHandle) -> Result<Vec<String>> {
        if self.attachments.is_empty() {
            return Ok(Vec::new());
        }
        let references =
            crate::codex_gui::prepare_cli_files(app, &mut self.attachments, self.transfer_mode)
                .map_err(Error::Worker)?;
        let documents = crate::codex_gui::cli_discovery_context(&self.attachments)
            .map_err(|_| Error::Invalid)?;
        if !documents.is_empty() {
            let value = self.context.get_or_insert_with(String::new);
            if !value.is_empty() {
                value.push('\n');
            }
            value.push_str(&documents);
            bounded(value, 128_000)?;
        }
        Ok(references)
    }
}

fn validate_images(images: &[String]) -> Result<()> {
    const MAX_IMAGES: usize = 8;
    const MAX_IMAGE_CHARS: usize = 6 * 1024 * 1024;
    if images.len() > MAX_IMAGES || images.iter().map(String::len).sum::<usize>() > MAX_IMAGE_CHARS
    {
        return Err(Error::Invalid);
    }
    for image in images {
        let (header, data) = image.split_once(',').ok_or(Error::Invalid)?;
        if !matches!(
            header,
            "data:image/png;base64"
                | "data:image/jpeg;base64"
                | "data:image/webp;base64"
                | "data:image/gif;base64"
        ) || data.is_empty()
            || data.len() > MAX_IMAGE_CHARS
            || !data
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='))
        {
            return Err(Error::Invalid);
        }
    }
    Ok(())
}

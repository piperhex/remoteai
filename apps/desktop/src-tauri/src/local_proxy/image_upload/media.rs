//! Visit only image blocks that are part of the final protocol's model input.
//! Tool arguments, text, result JSON, schemas and remote URLs are never upload sources.
use super::{
    cache::{self, Used},
    target::Target,
    upload,
};
use crate::models::ProviderApiFormat as Format;
use base64::{
    engine::general_purpose::{STANDARD, STANDARD_NO_PAD},
    Engine as _,
};
use serde_json::{json, Value};
use std::time::{Duration, Instant};

const MAX_IMAGE_BYTES: usize = 50 * 1024 * 1024;
const UPLOAD_BUDGET: Duration = Duration::from_secs(45);

pub(super) struct Image {
    pub mime: &'static str,
    pub filename: &'static str,
    pub bytes: Vec<u8>,
}

impl Image {
    fn decode(mime: &str, data: &str) -> Option<Self> {
        let (mime, filename) = match mime {
            "image/png" => ("image/png", "image.png"),
            "image/jpeg" | "image/jpg" => ("image/jpeg", "image.jpg"),
            "image/webp" => ("image/webp", "image.webp"),
            "image/gif" => ("image/gif", "image.gif"),
            _ => return None,
        };
        if data.is_empty() || data.len() > MAX_IMAGE_BYTES.div_ceil(3) * 4 {
            return None;
        }
        let engine = if data.ends_with('=') {
            &STANDARD
        } else {
            &STANDARD_NO_PAD
        };
        let bytes = engine.decode(data).ok()?;
        if bytes.is_empty() || bytes.len() > MAX_IMAGE_BYTES {
            return None;
        }
        Some(Self {
            mime,
            filename,
            bytes,
        })
    }

    fn responses_data(part: &Value) -> Option<(&str, &str)> {
        if !matches!(
            part["type"].as_str(),
            Some("input_image" | "computer_screenshot")
        ) || !part["file_id"].is_null()
        {
            return None;
        }
        let url = &part["image_url"];
        let data = url
            .as_str()
            .or_else(|| url["url"].as_str())?
            .strip_prefix("data:")?;
        data.split_once(";base64,")
    }

    fn responses(part: &Value) -> Option<Self> {
        let (mime, encoded) = Self::responses_data(part)?;
        Self::decode(mime, encoded)
    }

    fn messages(part: &Value) -> Option<Self> {
        let source = &part["source"];
        if part["type"] != "image" || source["type"] != "base64" {
            return None;
        }
        Self::decode(source["media_type"].as_str()?, source["data"].as_str()?)
    }

    fn gemini(part: &Value) -> Option<Self> {
        let data = &part["inlineData"];
        Self::decode(data["mimeType"].as_str()?, data["data"].as_str()?)
    }
}

#[derive(Default)]
pub(super) struct Changes {
    pub used: Vec<Used>,
    pub has_images: bool,
    pub other_files: bool,
}

pub(super) fn has_inline_image(body: &mut Value) -> bool {
    let mut found = false;
    visit(Format::OpenaiResponses, body, &mut |part| {
        if !found {
            found = Image::responses_data(part).is_some();
        }
    });
    found
}

pub(super) fn rewrite(
    format: Format,
    body: &mut Value,
    mut resolve: impl FnMut(Image) -> Option<Used>,
) -> Changes {
    let mut changes = Changes::default();
    let start = Instant::now();
    visit(format, body, &mut |part| {
        let image = match format {
            Format::OpenaiResponses => Image::responses(part),
            Format::AnthropicMessages => Image::messages(part),
            Format::GeminiGenerateContent => Image::gemini(part),
            Format::OpenaiChat => None,
        };
        let Some(image) = image else {
            changes.other_files |= !part["file_id"].is_null()
                || !part["source"]["file_id"].is_null()
                || !part["fileData"].is_null();
            return;
        };
        changes.has_images = true;
        if start.elapsed() >= UPLOAD_BUDGET {
            return;
        }
        let mime = image.mime;
        let Some(used) = resolve(image) else {
            return;
        };
        replace(part, format, &used.id, mime);
        changes.used.push(used);
    });
    changes
}

impl Target<'_> {
    pub(super) fn resolve(&self, image: Image) -> Option<Used> {
        let key = super::target::key(self.scope, image.mime, &image.bytes);
        let used = cache::shared().get(self.scope, key, || self.upload(image))?;
        let valid = match self.format {
            Format::GeminiGenerateContent => upload::valid_gemini_uri(&self.files, &used.id),
            _ => upload::valid_id(&used.id),
        };
        if !valid {
            cache::shared().forget(&used);
            return None;
        }
        Some(used)
    }
}

fn replace(part: &mut Value, format: Format, id: &str, mime: &str) {
    let Some(object) = part.as_object_mut() else {
        return;
    };
    match format {
        Format::OpenaiResponses => {
            if let Some(url) = object.remove("image_url") {
                if let Some(detail) = url.get("detail") {
                    object.entry("detail").or_insert_with(|| detail.clone());
                }
            }
            object.insert("file_id".into(), json!(id));
        }
        Format::AnthropicMessages => {
            object.insert("source".into(), json!({"type":"file", "file_id":id}));
        }
        Format::GeminiGenerateContent => {
            object.remove("inlineData");
            object.insert("fileData".into(), json!({"fileUri":id,"mimeType":mime}));
        }
        Format::OpenaiChat => {}
    }
}

fn blocks<'a>(parent: &'a mut Value, key: &str) -> impl Iterator<Item = &'a mut Value> {
    parent
        .get_mut(key)
        .and_then(Value::as_array_mut)
        .into_iter()
        .flatten()
}

fn visit(format: Format, body: &mut Value, apply: &mut impl FnMut(&mut Value)) {
    match format {
        Format::OpenaiResponses => {
            for item in blocks(body, "input") {
                responses_item(item, apply);
            }
        }
        Format::AnthropicMessages => {
            for message in blocks(body, "messages").filter(|message| message["role"] == "user") {
                for part in blocks(message, "content") {
                    messages_part(part, apply);
                }
            }
        }
        Format::GeminiGenerateContent => {
            for message in blocks(body, "contents").filter(|message| message["role"] == "user") {
                for part in blocks(message, "parts") {
                    gemini_part(part, apply);
                }
            }
        }
        Format::OpenaiChat => {}
    }
}

fn responses_item(item: &mut Value, apply: &mut impl FnMut(&mut Value)) {
    match item["type"].as_str() {
        Some("message") | None if item["role"] == "user" => blocks(item, "content").for_each(apply),
        Some("function_call_output" | "custom_tool_call_output") => {
            blocks(item, "output").for_each(apply)
        }
        Some("computer_call_output") if item["output"]["type"] == "computer_screenshot" => {
            apply(&mut item["output"]);
        }
        Some("input_image") => apply(item),
        _ => {}
    }
}

fn messages_part(part: &mut Value, apply: &mut impl FnMut(&mut Value)) {
    if part["type"] == "tool_result" {
        blocks(part, "content").for_each(apply);
    } else {
        apply(part);
    }
}

fn gemini_part(part: &mut Value, apply: &mut impl FnMut(&mut Value)) {
    if let Some(output) = part.get_mut("functionResponse") {
        blocks(output, "parts").for_each(apply);
    } else {
        apply(part);
    }
}

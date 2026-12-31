//! File creation is separate from the metered model transport. Never follow redirects,
//! forward client credentials, log payloads or expose file metadata to session capture.
use super::{
    cache::Reference,
    media::Image,
    target::{safe_url, Target},
};
use crate::models::ProviderApiFormat as Format;
use reqwest::blocking::{multipart, Client, Response};
use serde_json::{json, Value};
use std::{io::Read, time::Duration};
use url::Url;

const UPLOAD_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_METADATA_BYTES: u64 = 64 * 1024;

impl Target<'_> {
    pub(super) fn upload(&self, image: Image) -> Option<Reference> {
        let client = super::super::http_clients::blocking(UPLOAD_TIMEOUT, 0).ok()?;
        match self.format {
            Format::OpenaiResponses | Format::AnthropicMessages => self.multipart(&client, image),
            Format::GeminiGenerateContent => self.gemini(&client, image),
            Format::OpenaiChat => None,
        }
    }

    fn multipart(&self, client: &Client, image: Image) -> Option<Reference> {
        let part = multipart::Part::bytes(image.bytes)
            .file_name(image.filename)
            .mime_str(image.mime)
            .ok()?;
        let mut form = multipart::Form::new().part("file", part);
        if self.format == Format::OpenaiResponses {
            form = form.text("purpose", "vision");
        }
        let response = self
            .authenticate(client.post(self.files.clone()))
            .multipart(form)
            .send()
            .ok()?;
        let value = metadata(response)?;
        if value.get("error").is_some_and(|error| !error.is_null())
            || value.get("object").is_some_and(|kind| kind != "file")
            || value.get("type").is_some_and(|kind| kind != "file")
            || !value["output"].is_null()
            || !value["choices"].is_null()
            || !value["usage"].is_null()
            || matches!(
                value["status"].as_str(),
                Some("error" | "failed" | "expired" | "deleted" | "processing" | "pending")
            )
        {
            return None;
        }
        let id = value["id"].as_str()?;
        if !valid_id(id) {
            return None;
        }
        Reference::new(id.to_owned(), expiration(&value["expires_at"])?)
    }

    fn gemini(&self, client: &Client, image: Image) -> Option<Reference> {
        let response = self
            .authenticate(client.post(self.files.clone()))
            .header("X-Goog-Upload-Protocol", "resumable")
            .header("X-Goog-Upload-Command", "start")
            .header("X-Goog-Upload-Header-Content-Length", image.bytes.len())
            .header("X-Goog-Upload-Header-Content-Type", image.mime)
            .json(&json!({"file":{"display_name":image.filename}}))
            .send()
            .ok()?;
        if !response.status().is_success() {
            return None;
        }
        let location = response.headers().get("x-goog-upload-url")?.to_str().ok()?;
        let upload = Url::parse(location).ok()?;
        // The upload session URL is a capability. Never send bytes to another host or tenant path.
        if !safe_url(&upload)
            || upload.origin() != self.files.origin()
            || upload.path() != self.files.path()
        {
            return None;
        }
        let response = client
            .post(upload)
            .header("X-Goog-Upload-Offset", "0")
            .header("X-Goog-Upload-Command", "upload, finalize")
            .header(reqwest::header::CONTENT_TYPE, image.mime)
            .body(image.bytes)
            .send()
            .ok()?;
        let value = metadata(response)?;
        let file = &value["file"];
        if !value["error"].is_null()
            || file.get("state").is_some_and(|state| state != "ACTIVE")
            || !file["error"].is_null()
        {
            return None;
        }
        let uri = file["uri"].as_str()?;
        if !valid_gemini_uri(&self.files, uri) {
            return None;
        }
        Reference::new(uri.to_owned(), expiration(&file["expirationTime"])?)
    }
}

pub(super) fn metadata(response: Response) -> Option<Value> {
    if !response.status().is_success() {
        return None;
    }
    let mut buffer = Vec::new();
    response
        .take(MAX_METADATA_BYTES + 1)
        .read_to_end(&mut buffer)
        .ok()?;
    if buffer.len() as u64 > MAX_METADATA_BYTES {
        return None;
    }
    serde_json::from_slice(&buffer).ok()
}

pub(super) fn expiration(value: &Value) -> Option<Option<i64>> {
    if value.is_null() {
        return Some(None);
    }
    let seconds = value.as_i64().or_else(|| {
        chrono::DateTime::parse_from_rfc3339(value.as_str()?)
            .ok()
            .map(|date| date.timestamp())
    })?;
    Some(Some(seconds))
}

pub(super) fn valid_id(id: &str) -> bool {
    id.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
        && id.len() <= 512
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
}

pub(super) fn valid_gemini_uri(files: &Url, id: &str) -> bool {
    let Some(root) = files.path().strip_suffix("/upload/v1beta/files") else {
        return false;
    };
    let Ok(url) = Url::parse(id) else {
        return false;
    };
    if !safe_url(&url) || url.origin() != files.origin() || url.query().is_some() {
        return false;
    }
    let Some(path) = url.path().strip_prefix(root) else {
        return false;
    };
    path.strip_prefix("/v1beta/files/")
        .or_else(|| path.strip_prefix("/v1/files/"))
        .is_some_and(valid_id)
}

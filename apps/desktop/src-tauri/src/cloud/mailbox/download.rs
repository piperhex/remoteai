use super::*;
use reqwest::header::{CONTENT_RANGE, CONTENT_TYPE};

pub(super) const MIME: &str = "application/octet-stream";
const TOO_LARGE: &str = "client.mail.attachmentTooLarge";

pub(super) async fn read(mut response: reqwest::Response) -> Result<Vec<u8>, String> {
    if response.status() == StatusCode::PAYLOAD_TOO_LARGE {
        return Err(TOO_LARGE.into());
    }
    let mime = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next());
    if response.status() != StatusCode::OK
        || response.headers().contains_key(CONTENT_RANGE)
        || !mime.is_some_and(|mime| mime.trim().eq_ignore_ascii_case(MIME))
    {
        return Err(UNAVAILABLE.into());
    }
    let size = response.content_length();
    if size.is_some_and(|size| size > MAX_ATTACHMENT_BYTES as u64) {
        return Err(TOO_LARGE.into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| UNAVAILABLE)? {
        if bytes.len().saturating_add(chunk.len()) > MAX_ATTACHMENT_BYTES {
            return Err(TOO_LARGE.into());
        }
        bytes.extend_from_slice(&chunk);
    }
    if size.is_some_and(|size| size != bytes.len() as u64) {
        return Err(UNAVAILABLE.into());
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests;

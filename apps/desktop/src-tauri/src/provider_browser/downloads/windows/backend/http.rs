//! Reissue only the final, credential-free GET seen by this tab. No redirects: a
//! login page or an expired signed link must not get saved under the original name.
use super::{Failure, Result};
use crate::download_files::MAX_FILE_BYTES;
use reqwest::{
    header::{self, HeaderMap, HeaderValue},
    Client, Response, StatusCode, Url,
};
use std::time::Duration;

const HEADER_TIMEOUT: Duration = Duration::from_secs(15);
const BODY_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Default)]
pub(in super::super) struct Metadata {
    pub mime: String,
    pub etag: String,
    pub disposition: String,
    pub length: Option<i64>,
    pub cache_probe: bool,
}

#[derive(Clone)]
pub(in super::super) struct Source {
    url: Url,
    size: Option<u64>,
    mime: String,
    etag: Option<HeaderValue>,
    disposition: Option<HeaderValue>,
}

pub(in super::super) struct Stream {
    pub source: Source,
    pub response: Response,
    pub offset: u64,
}

impl Source {
    pub(in super::super) fn new(url: &str, length: i64, metadata: Metadata) -> Option<Self> {
        let mut url = Url::parse(url).ok()?;
        url.set_fragment(None);
        let size = u64::try_from(metadata.length.unwrap_or(length)).ok();
        if !matches!(url.scheme(), "https" | "http")
            || !url.has_host()
            || !url.username().is_empty()
            || url.password().is_some()
            || metadata
                .length
                .is_some_and(|n| (metadata.cache_probe || length >= 0) && length != n)
            || size.is_some_and(|size| size > MAX_FILE_BYTES)
        {
            return None;
        }
        Some(Self {
            url,
            size,
            mime: media_type(&metadata.mime).to_ascii_lowercase(),
            etag: strong_etag(&metadata.etag),
            disposition: if metadata.disposition.is_empty() {
                None
            } else {
                Some(HeaderValue::from_str(&metadata.disposition).ok()?)
            },
        })
    }

    pub(in super::super) fn size(&self) -> u64 {
        self.size.unwrap_or(0)
    }

    pub(super) fn complete(&self, received: u64) -> bool {
        self.size.is_none_or(|size| size == received)
    }

    pub(super) fn accepts(&self, received: u64) -> bool {
        received <= self.size.unwrap_or(MAX_FILE_BYTES)
    }

    pub(in super::super) async fn open(&self, received: u64) -> Result<Stream> {
        tokio::time::timeout(HEADER_TIMEOUT, self.connect(received))
            .await
            .map_err(|_| Failure::Network)?
    }

    async fn connect(&self, received: u64) -> Result<Stream> {
        let builder = Client::builder()
            .user_agent("RemoteAI-Downloads")
            .redirect(reqwest::redirect::Policy::none())
            .no_gzip()
            .no_brotli()
            .no_deflate()
            .no_zstd()
            .read_timeout(BODY_TIMEOUT);
        let client = crate::system_proxy::apply_async(builder, &self.url)
            .await
            .map_err(|_| Failure::Network)?
            .build()
            .map_err(|_| Failure::Network)?;
        let mut request = client
            .get(self.url.clone())
            .header(header::ACCEPT_ENCODING, "identity");
        // Without a strong validator there is no proof two responses are the same file.
        let offset = if let (Some(tag), Some(size)) = (&self.etag, self.size) {
            if received > 0 && received < size {
                request = request
                    .header(header::RANGE, format!("bytes={received}-"))
                    .header(header::IF_RANGE, tag.clone());
                received
            } else {
                0
            }
        } else {
            0
        };
        let response = request.send().await.map_err(|_| Failure::Network)?;
        let mut source = self.clone();
        let offset = source.validate(
            response.status(),
            response.headers(),
            response.content_length(),
            offset,
        )?;
        Ok(Stream {
            source,
            response,
            offset,
        })
    }

    fn validate(
        &mut self,
        status: StatusCode,
        headers: &HeaderMap,
        length: Option<u64>,
        offset: u64,
    ) -> Result<u64> {
        if status.is_server_error()
            || matches!(
                status,
                StatusCode::REQUEST_TIMEOUT | StatusCode::TOO_MANY_REQUESTS
            )
        {
            return Err(Failure::Network);
        }
        // A validated If-Range response can omit representation headers that
        // were already sent with the full GET. Reject changed values either way.
        let partial = status == StatusCode::PARTIAL_CONTENT && offset > 0;
        let disposition = headers.get(header::CONTENT_DISPOSITION);
        if headers
            .get(header::CONTENT_ENCODING)
            .is_some_and(|value| value != "identity")
            || self
                .etag
                .as_ref()
                .is_some_and(|tag| headers.get(header::ETAG) != Some(tag))
            || self.disposition.as_ref().is_some_and(|name| {
                disposition != Some(name) && (!partial || disposition.is_some())
            })
        {
            return Err(Failure::Mismatch);
        }
        let mime = headers
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(media_type)
            .unwrap_or("");
        if (!partial || headers.contains_key(header::CONTENT_TYPE))
            && !self.mime.eq_ignore_ascii_case(mime)
        {
            return Err(Failure::Mismatch);
        }
        match status {
            StatusCode::OK if !headers.contains_key(header::CONTENT_RANGE) => {
                if length.is_some_and(|n| !self.accepts(n) || !self.complete(n)) {
                    return Err(Failure::Mismatch);
                }
                self.size = self.size.or(length);
                self.etag = headers
                    .get(header::ETAG)
                    .and_then(|v| v.to_str().ok())
                    .and_then(strong_etag);
                Ok(0)
            }
            StatusCode::PARTIAL_CONTENT if offset > 0 => {
                self.validate_range(headers, length, offset)
            }
            _ => Err(Failure::Mismatch),
        }
    }

    fn validate_range(&self, headers: &HeaderMap, length: Option<u64>, offset: u64) -> Result<u64> {
        let size = self
            .size
            .filter(|&size| offset < size)
            .ok_or(Failure::Mismatch)?;
        let expected = format!("bytes {offset}-{}/{size}", size - 1);
        if headers
            .get(header::CONTENT_RANGE)
            .is_none_or(|v| v != &expected)
            || length.is_some_and(|length| length != size - offset)
        {
            return Err(Failure::Mismatch);
        }
        Ok(offset)
    }
}

fn media_type(value: &str) -> &str {
    value.split(';').next().unwrap_or_default().trim()
}

pub(in super::super) fn strong_etag(value: &str) -> Option<HeaderValue> {
    let tag = value.trim();
    (tag.len() >= 2
        && tag.starts_with('"')
        && tag.ends_with('"')
        && !tag[1..tag.len() - 1].contains('"'))
    .then(|| HeaderValue::from_str(tag).ok())
    .flatten()
}

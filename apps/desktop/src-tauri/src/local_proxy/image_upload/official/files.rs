//! Codex files use a signed storage URL. Only the two first-party JSON requests
//! receive account credentials. Never log a signed URL, raw response or upload header.
use super::{cache::Reference, media::Image, upload, Official};
use crate::local_proxy::{authenticate_official_request, http_clients, ORIGINATOR};
use reqwest::{
    blocking::Client,
    header::{HeaderMap, HeaderName},
};
use serde_json::{json, Value};
use std::time::{Duration, Instant};
use url::Url;

const UPLOAD_TIMEOUT: Duration = Duration::from_secs(30);
const RETRY_DELAY: Duration = Duration::from_millis(250);

impl Official<'_> {
    pub(super) fn upload(&self, image: Image) -> Option<Reference> {
        let deadline = Instant::now() + UPLOAD_TIMEOUT;
        let client = http_clients::blocking(UPLOAD_TIMEOUT, 0).ok()?;
        let create =
            json!({"file_name":image.filename, "file_size":image.bytes.len(), "use_case":"codex"});
        let record = self.post(&client, self.files.clone(), &create, deadline)?;
        let id = record["file_id"]
            .as_str()
            .filter(|id| upload::valid_id(id))?;
        let url = Url::parse(record["upload_url"].as_str()?).ok()?;
        if !self.allowed_storage(&url) {
            return None;
        }
        let len = image.bytes.len() as u64;
        put_blob(&client, url, &record, image, deadline)?;
        let mut finalize = self.files.clone();
        finalize.path_segments_mut().ok()?.push(id).push("uploaded");
        let result = self.finalize(&client, finalize, deadline)?;
        if result["file_size_bytes"]
            .as_u64()
            .is_some_and(|size| size != len)
        {
            return None;
        }
        let expires = upload::expiration(&result["expires_at"])?
            .into_iter()
            .chain(upload::expiration(&record["expires_at"])?)
            .min();
        Reference::new(id.into(), expires)
    }

    fn post(&self, client: &Client, url: Url, data: &Value, deadline: Instant) -> Option<Value> {
        let request = authenticate_official_request(client.post(url), self.authentication)
            .header("originator", ORIGINATOR)
            .header("user-agent", format!("{ORIGINATOR}/{}", self.version))
            .header("version", self.version)
            .timeout(deadline.checked_duration_since(Instant::now())?);
        let value = upload::metadata(request.json(data).send().ok()?)?;
        value["error"].is_null().then_some(value)
    }

    fn finalize(&self, client: &Client, url: Url, deadline: Instant) -> Option<Value> {
        loop {
            let result = self.post(client, url.clone(), &json!({}), deadline)?;
            match result["status"].as_str()? {
                "success" => return Some(result),
                "retry" if Instant::now() + RETRY_DELAY < deadline => {
                    std::thread::sleep(RETRY_DELAY)
                }
                _ => return None,
            }
        }
    }

    fn allowed_storage(&self, url: &Url) -> bool {
        if !url.username().is_empty() || url.password().is_some() || url.fragment().is_some() {
            return false;
        }
        #[cfg(test)]
        if self.files.scheme() == "http" {
            return self.files.origin() == url.origin();
        }
        let Some(host) = url.domain() else {
            return false;
        };
        url.scheme() == "https"
            && url.port().is_none()
            && (host == "chatgpt.com"
                || [
                    ".oaiusercontent.com",
                    ".blob.core.windows.net",
                    ".openai.com",
                    ".chatgpt.com",
                ]
                .iter()
                .any(|suffix| host.ends_with(suffix)))
    }
}

fn storage_headers(target: &mut HeaderMap, headers: &Value) -> Option<()> {
    if headers.is_null() {
        return Some(());
    }
    for (name, value) in headers.as_object()? {
        let name = name.to_ascii_lowercase();
        if !name.starts_with("x-ms-") && !matches!(name.as_str(), "content-type" | "content-md5") {
            return None;
        }
        target.insert(
            HeaderName::from_bytes(name.as_bytes()).ok()?,
            value.as_str()?.parse().ok()?,
        );
    }
    Some(())
}

fn put_blob(
    client: &Client,
    url: Url,
    record: &Value,
    image: Image,
    deadline: Instant,
) -> Option<()> {
    let mut headers = HeaderMap::new();
    headers.insert("content-type", image.mime.parse().ok()?);
    headers.insert("x-ms-blob-type", "BlockBlob".parse().ok()?);
    headers.insert(
        "x-ms-client-request-id",
        uuid::Uuid::new_v4().to_string().parse().ok()?,
    );
    storage_headers(&mut headers, &record["upload_headers"])?;
    let result = client
        .put(url)
        .headers(headers)
        .timeout(deadline.checked_duration_since(Instant::now())?)
        .body(image.bytes)
        .send()
        .ok()?;
    result.status().is_success().then_some(())
}

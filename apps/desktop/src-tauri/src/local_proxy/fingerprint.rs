//! Single-target model probes. No active route, previous conversation, tool definitions,
//! provider fallback, automatic switching or upstream-supplied error text.
use super::{
    authenticate_official_request, build_upstream_url, official_client_headers,
    official_credentials, official_url, OfficialCredentialOptions, OfficialCredentialPurpose,
    OfficialHttpRequest, UPSTREAM_CONNECT_TIMEOUT,
};
use crate::{
    model_fingerprint::Failure,
    models::{ProviderApiFormat, ProviderKind, ProviderProfile},
    providers::ensure_not_local_proxy_base_url,
};
use reqwest::blocking::Client;
use serde_json::{json, Value};
use std::{io::Read, time::Duration};
use tauri::{AppHandle, Runtime};
use tiny_http::Method;
use url::Url;
use zeroize::Zeroizing;

const MAX_REPLY_BYTES: usize = 2 * 1024 * 1024;
const PROBE_TIMEOUT: Duration = Duration::from_secs(120);
type Result<T> = std::result::Result<T, Failure>;

fn checked_status(status: u16) -> Result<()> {
    match status {
        200..=299 => Ok(()),
        401 | 403 => Err(Failure::Credentials),
        402 | 429 => Err(Failure::Quota),
        _ => Err(Failure::Connection),
    }
}

fn read_reply(reader: impl Read) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    reader
        .take((MAX_REPLY_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| Failure::Connection)?;
    if bytes.len() > MAX_REPLY_BYTES {
        return Err(Failure::InvalidReply);
    }
    Ok(bytes)
}

/// A challenge is a single billable submission. Never enter proxy failover, redirects,
/// automatic retries or a shared conversation transport.
fn probe_client(url: &Url) -> Result<Client> {
    let builder = Client::builder()
        .connect_timeout(UPSTREAM_CONNECT_TIMEOUT)
        .timeout(PROBE_TIMEOUT)
        .retry(reqwest::retry::never())
        .redirect(reqwest::redirect::Policy::none());
    let builder = if loopback(url) {
        builder.no_proxy()
    } else {
        crate::system_proxy::apply(builder)
    };
    builder.build().map_err(|_| Failure::Connection)
}

fn responses_body(model: &str, prompt: &str) -> Value {
    json!({
        "model": model, "store": false, "stream": true,
        "input": [{ "role": "user", "content": [{ "type": "input_text", "text": prompt }] }]
    })
}

pub(crate) fn official<R: Runtime>(
    app: &AppHandle<R>,
    id: &str,
    model: &str,
    prompt: &str,
) -> Result<Vec<u8>> {
    if id.is_empty()
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        return Err(Failure::Unavailable);
    }
    let url = Url::parse(&official_url("/v1/responses")).map_err(|_| Failure::Unsupported)?;
    let client = probe_client(&url)?;
    let credentials = official_credentials(
        app,
        &client,
        OfficialCredentialOptions {
            purpose: OfficialCredentialPurpose::Default,
            session_id: None,
            account_id_override: Some(id),
        },
    )
    .map_err(|_| Failure::Credentials)?;
    let mut body = responses_body(model, prompt);
    body["instructions"] = json!("");
    let bytes = serde_json::to_vec(&body).map_err(|_| Failure::InvalidReply)?;
    let headers = [
        ("Content-Type".into(), "application/json".into()),
        ("Accept".into(), "text/event-stream".into()),
    ];
    let upstream = OfficialHttpRequest {
        method: &Method::Post,
        url: url.as_str(),
        headers: &headers,
        body: &bytes,
    };
    let request =
        authenticate_official_request(client.post(url.clone()), &credentials.authentication);
    let mut request = official_client_headers::apply(app, request, &upstream)
        .body(bytes)
        .build()
        .map_err(|_| Failure::Credentials)?;
    // The conversation proxy has a separate zstd decoder. Let reqwest negotiate its own encoding here.
    request
        .headers_mut()
        .remove(reqwest::header::ACCEPT_ENCODING);
    let response = client.execute(request).map_err(|_| Failure::Connection)?;
    checked_status(response.status().as_u16())?;
    read_reply(response)
}

fn loopback(url: &Url) -> bool {
    match url.host() {
        Some(url::Host::Domain(host)) => host.eq_ignore_ascii_case("localhost"),
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
        None => false,
    }
}

fn endpoint(provider: &ProviderProfile, model: &str) -> Result<(Url, ProviderApiFormat)> {
    if provider.kind != ProviderKind::Custom
        || provider.api_key.trim().is_empty()
        || model.trim().is_empty()
        || provider.request_options.as_ref().is_some_and(|options| {
            options.use_full_url || !options.headers.is_empty() || !options.body.is_empty()
        })
    {
        return Err(Failure::Unsupported);
    }
    let format = provider
        .model_api_formats
        .get(model)
        .copied()
        .unwrap_or(provider.api_format);
    let route = match format {
        ProviderApiFormat::OpenaiResponses => "/responses",
        ProviderApiFormat::OpenaiChat => "/chat/completions",
        _ => return Err(Failure::Unsupported),
    };
    ensure_not_local_proxy_base_url(&provider.base_url).map_err(|_| Failure::Unsupported)?;
    let url = Url::parse(&provider.base_url).map_err(|_| Failure::Unsupported)?;
    if !(url.scheme() == "https" || (url.scheme() == "http" && loopback(&url)))
        || url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(Failure::Unsupported);
    }
    let endpoint = build_upstream_url(&provider.base_url, route);
    Ok((
        Url::parse(&endpoint).map_err(|_| Failure::Unsupported)?,
        format,
    ))
}

pub(crate) fn supported(provider: &ProviderProfile, model: &str) -> bool {
    endpoint(provider, model).is_ok()
}

pub(crate) struct ProviderProbe {
    client: Client,
    url: Url,
    key: Zeroizing<String>,
    format: ProviderApiFormat,
    model: String,
}

impl ProviderProbe {
    pub(crate) fn new(provider: ProviderProfile, model: String) -> Result<Self> {
        let (url, format) = endpoint(&provider, &model)?;
        Ok(Self {
            client: probe_client(&url)?,
            url,
            format,
            model,
            key: Zeroizing::new(provider.api_key),
        })
    }

    pub(crate) fn send(&self, prompt: &str) -> Result<Vec<u8>> {
        let body = match self.format {
            ProviderApiFormat::OpenaiChat => json!({
                "model": self.model, "stream": true,
                "messages": [{ "role": "user", "content": prompt }]
            }),
            ProviderApiFormat::OpenaiResponses => responses_body(&self.model, prompt),
            _ => return Err(Failure::Unsupported),
        };
        let response = self
            .client
            .post(self.url.clone())
            .bearer_auth(self.key.trim())
            .header("Accept", "text/event-stream, application/json")
            .json(&body)
            .send()
            .map_err(|_| Failure::Connection)?;
        checked_status(response.status().as_u16())?;
        read_reply(response)
    }
}

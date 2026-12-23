//! Derive a Files endpoint only from the selected provider's actual model URL.
//! Never turn an arbitrary endpoint override or an image URL into an upload destination.
use super::{cache::Key, ProviderRequest};
use crate::models::{ProviderApiFormat as Format, ProviderProfile};
use reqwest::blocking::RequestBuilder;
use sha2::{Digest, Sha256};
use url::Url;

pub(super) struct Target<'a> {
    pub provider: &'a ProviderProfile,
    pub format: Format,
    pub files: Url,
    pub scope: Key,
    account_headers: Vec<(String, String)>,
}

impl<'a> Target<'a> {
    pub fn new(request: &ProviderRequest<'a>, format: Format) -> Option<Self> {
        let provider = request.provider;
        let files = files_url(request.url, format)?;
        // Only the Gemini adapter strips this alternative credential before preparing the request.
        // A request with an ambiguous upstream identity must not participate in file reuse.
        if request
            .headers
            .iter()
            .any(|(key, _)| key.eq_ignore_ascii_case("x-goog-api-key"))
        {
            return None;
        }
        let configured = provider
            .request_options
            .as_ref()
            .map(|options| &options.headers);
        let mut account_headers = request
            .headers
            .iter()
            .filter(|(name, _)| {
                account_header(name)
                    && !configured.is_some_and(|headers| {
                        headers.keys().any(|key| key.eq_ignore_ascii_case(name))
                    })
            })
            .map(|(key, value)| (key.to_ascii_lowercase(), value.clone()))
            .collect::<Vec<_>>();
        // The order and casing may differ between clients. Duplicate tenant selectors are ambiguous.
        account_headers.sort_unstable();
        if account_headers
            .windows(2)
            .any(|pair| pair[0].0 == pair[1].0)
        {
            return None;
        }
        // Hash a framed tuple. Neither credentials nor standalone credential hashes go on disk.
        let identity = serde_json::to_vec(&(
            &provider.id,
            provider.base_url.as_str(),
            files.as_str(),
            format,
            provider.api_key.trim(),
            configured,
            &account_headers,
        ))
        .ok()?;
        Some(Self {
            provider,
            format,
            files,
            scope: Sha256::digest(identity).into(),
            account_headers,
        })
    }

    pub fn authenticate(&self, request: RequestBuilder) -> RequestBuilder {
        let mut request = super::super::apply_forward_headers(request, &self.account_headers, true);
        if self.format == Format::AnthropicMessages {
            request = request.header(
                "anthropic-version",
                super::super::anthropic_upstream::ANTHROPIC_VERSION,
            );
        }
        let key = self.provider.api_key.trim();
        if !key.is_empty() {
            request = match self.format {
                Format::AnthropicMessages => request.header("x-api-key", key),
                Format::GeminiGenerateContent => request.header("x-goog-api-key", key),
                _ => request.bearer_auth(key),
            };
        }
        super::super::provider_request_options::headers(request, self.provider)
    }

    pub fn key(&self, mime: &str, bytes: &[u8]) -> Key {
        Sha256::new()
            .chain_update(self.scope)
            .chain_update(mime)
            .chain_update([0])
            .chain_update(bytes)
            .finalize()
            .into()
    }
}

fn account_header(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "openai-organization"
            | "openai-project"
            | "anthropic-workspace-id"
            | "x-goog-user-project"
            | "x-tenant-id"
            | "x-account-id"
            | "x-project-id"
            | "x-organization-id"
            | "x-workspace-id"
    )
}

fn files_url(endpoint: &str, format: Format) -> Option<Url> {
    let mut url = Url::parse(endpoint).ok()?;
    if !safe_url(&url) {
        return None;
    }
    if url.query().is_some() {
        if format != Format::GeminiGenerateContent || url.query() != Some("alt=sse") {
            return None;
        }
        url.set_query(None);
    }
    let path = url.path().trim_end_matches('/');
    let files = match format {
        Format::OpenaiResponses => format!("{}/files", path.strip_suffix("/responses")?),
        Format::AnthropicMessages => format!("{}/files", path.strip_suffix("/messages")?),
        Format::GeminiGenerateContent => {
            let (root, operation) = path.rsplit_once("/v1beta/models/")?;
            if operation.contains('/')
                || !matches!(
                    operation.rsplit_once(':')?.1,
                    "generateContent" | "streamGenerateContent"
                )
            {
                return None;
            }
            format!("{root}/upload/v1beta/files")
        }
        Format::OpenaiChat => return None,
    };
    url.set_path(&files);
    Some(url)
}

pub(super) fn safe_url(url: &Url) -> bool {
    matches!(url.scheme(), "https" | "http")
        && url.host_str().is_some()
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none()
}

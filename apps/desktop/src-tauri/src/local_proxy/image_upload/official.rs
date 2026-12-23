//! Upload only after the official HTTP route and OAuth account are final. WebSocket
//! continuation, conversation history and failover always keep their original input.
use super::{cache, media, send_images, target, upload, Destination, ResultResponse};
use crate::local_proxy::{
    official_image_settings,
    request_error::{Problem, RequestError, Stage},
    responses_lite, OfficialProxyCredentials, OfficialRequestAuthentication,
    OFFICIAL_CODEX_BASE_URL,
};
use crate::models::ProviderApiFormat;
use reqwest::{blocking::RequestBuilder, header::CONTENT_ENCODING};
use serde_json::Value;
use sha2::{Digest, Sha256};
use url::Url;

mod files;

pub(in crate::local_proxy) struct Plan {
    value: Value,
    encoding: String,
    files: Url,
}

impl Plan {
    pub(in crate::local_proxy) fn new(
        endpoint: &str,
        value: &mut Value,
        encoding: &str,
    ) -> Option<Self> {
        if !media::has_inline_image(value) || !official_image_settings::enabled() {
            return None;
        }
        let files = files_endpoint(endpoint)?;
        Some(Self {
            value: value.take(),
            encoding: encoding.into(),
            files,
        })
    }

    pub(in crate::local_proxy) fn send(
        self,
        mut request: RequestBuilder,
        credentials: &OfficialProxyCredentials,
        version: &str,
        send: impl Fn(RequestBuilder) -> ResultResponse,
    ) -> ResultResponse {
        let encoding = if responses_lite::is_identity(&self.encoding) {
            request = request.header(CONTENT_ENCODING, "zstd");
            "zstd"
        } else {
            &self.encoding
        };
        let wire = |input: Option<&Value>| {
            let bytes = serde_json::to_vec(input.unwrap_or(&self.value))
                .map_err(|_| RequestError::new(Stage::Request, Problem::Encode).wire())?;
            let body = responses_lite::encode(&bytes, encoding).map_err(|error| error.wire())?;
            let builder = request
                .try_clone()
                .ok_or_else(|| RequestError::new(Stage::Request, Problem::Prepare).wire())?;
            send(builder.body(body))
        };
        let Some(target) = Official::new(&self.files, credentials, version) else {
            return wire(None);
        };
        send_images(
            &target,
            self.value.clone(),
            || Some(self.value.clone()),
            wire,
        )
    }
}

fn files_endpoint(endpoint: &str) -> Option<Url> {
    let base = endpoint.strip_suffix("/responses")?;
    if base != OFFICIAL_CODEX_BASE_URL {
        #[cfg(not(test))]
        return None;
        #[cfg(test)]
        if !base.starts_with("http://127.0.0.1:")
            || Url::parse(base).ok()?.host_str()? != "127.0.0.1"
        {
            return None;
        }
    }
    Url::parse(&format!("{}/files", base.strip_suffix("/codex")?)).ok()
}

struct Official<'a> {
    files: &'a Url,
    authentication: &'a OfficialRequestAuthentication,
    version: &'a str,
    scope: cache::Key,
}

impl<'a> Official<'a> {
    fn new(
        files: &'a Url,
        credentials: &'a OfficialProxyCredentials,
        version: &'a str,
    ) -> Option<Self> {
        let OfficialRequestAuthentication::OAuth {
            chatgpt_account_id, ..
        } = &credentials.authentication
        else {
            return None;
        };
        let account = credentials.token_usage_account.account_id.trim();
        if account.is_empty() {
            return None;
        }
        // The managed account and workspace are stable across access token refresh.
        let identity = serde_json::to_vec(&(
            "codex-image-v1",
            files.as_str(),
            account,
            chatgpt_account_id,
        ))
        .ok()?;
        Some(Self {
            files,
            authentication: &credentials.authentication,
            version,
            scope: Sha256::digest(identity).into(),
        })
    }

    fn resolve(&self, image: media::Image) -> Option<cache::Used> {
        let key = target::key(self.scope, image.mime, &image.bytes);
        let used = cache::shared().get(self.scope, key, || self.upload(image))?;
        if !upload::valid_id(&used.id) {
            cache::shared().forget(&used);
            return None;
        }
        self.record(if used.fresh { "uploaded" } else { "reused" });
        Some(used)
    }
}

impl Destination for Official<'_> {
    fn scope(&self) -> cache::Key {
        self.scope
    }
    fn record(&self, outcome: &'static str) {
        crate::local_proxy::diagnostic_event(serde_json::json!({
            "event":"official_image_upload", "outcome":outcome
        }));
    }
    fn rewrite(&self, value: &mut Value) -> media::Changes {
        media::rewrite(ProviderApiFormat::OpenaiResponses, value, |image| {
            self.resolve(image)
        })
    }
}

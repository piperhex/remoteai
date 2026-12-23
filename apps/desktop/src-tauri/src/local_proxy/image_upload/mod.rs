//! Provider-scoped file references are a last-mile HTTP optimization. Routing, protocol
//! conversion, conversation history and fallback attempts always retain the original images.
mod cache;
mod media;
mod rejection;
mod replay;
mod store;
mod target;
mod upload;

use super::{transport_settings, ReqwestResponse};
use crate::models::{ProviderApiFormat as Format, ProviderKind, ProviderProfile};
pub(super) use replay::ReplayGuard;
use reqwest::blocking::RequestBuilder;
use serde_json::{json, Value};
pub(super) use store::RequestScope;
use target::Target;

pub(super) struct ProviderRequest<'a> {
    pub provider: &'a ProviderProfile,
    pub headers: &'a [(String, String)],
    pub url: &'a str,
}

#[derive(Clone, Copy)]
pub(super) enum Body<'a> {
    Responses(&'a [u8]),
    Messages(&'a Value),
    Gemini(&'a Value),
    Other(&'a [u8]),
}

impl Body<'_> {
    fn prepare(self) -> Option<(Format, Value)> {
        match self {
            Self::Responses(bytes) => {
                // Text-only histories can be large. Avoid parsing them again on this opt-in path.
                let text = std::str::from_utf8(bytes).ok()?;
                if !text.contains("input_image") && !text.contains("computer_screenshot") {
                    return None;
                }
                Some((Format::OpenaiResponses, serde_json::from_slice(bytes).ok()?))
            }
            Self::Messages(body) => Some((Format::AnthropicMessages, body.clone())),
            Self::Gemini(body) => Some((Format::GeminiGenerateContent, body.clone())),
            Self::Other(_) => None,
        }
    }

    fn apply(self, request: RequestBuilder) -> RequestBuilder {
        match self {
            Self::Responses(bytes) | Self::Other(bytes) => request.body(bytes.to_vec()),
            Self::Messages(body) | Self::Gemini(body) => request.json(body),
        }
    }
}

type ResultResponse = Result<ReqwestResponse, String>;

impl ProviderRequest<'_> {
    pub(super) fn send(
        &self,
        body: Body<'_>,
        build: impl Fn() -> RequestBuilder,
        failure_context: &str,
    ) -> ResultResponse {
        let send = |input: Option<&Value>| {
            super::send_with_timeout_retries(
                || match input {
                    Some(value) => build().json(value),
                    None => body.apply(build()),
                },
                failure_context,
            )
        };
        if self.provider.kind != ProviderKind::Custom
            || self.provider.image_upload_enabled != Some(true)
        {
            return send(None);
        }
        let Some((format, mut value)) = body.prepare() else {
            return send(None);
        };
        let Some(target) = Target::new(self, format) else {
            return send(None);
        };
        let changes = target.rewrite(&mut value);
        if !changes.has_images {
            return send(None);
        }
        ReplayGuard::mark_image();
        // A 307 or 308 would otherwise forward the file ID (or fallback image) to a different destination.
        let _direct =
            transport_settings::RequestScope::enter(crate::models::ProxyTransportSettings {
                max_redirects: 0,
                ..transport_settings::current()
            });
        if changes.used.is_empty() {
            event("inline");
            return send(None);
        }
        event("referenced");
        let mut response = send(Some(&value))?;
        match rejection::inspect(&mut response, &changes, &value)? {
            None => Ok(response),
            Some(rejection::Recovery::Refresh) => target.refresh(body, send),
            Some(rejection::Recovery::Original) => {
                cache::shared().pause(target.scope, cache::Pause::References);
                event("reference_rejected");
                send(None)
            }
        }
    }
}

impl Target<'_> {
    fn refresh(
        &self,
        body: Body<'_>,
        send: impl Fn(Option<&Value>) -> ResultResponse,
    ) -> ResultResponse {
        let Some((_, mut value)) = body.prepare() else {
            return send(None);
        };
        let changes = self.rewrite(&mut value);
        if changes.used.is_empty() {
            return send(None);
        }
        event("reference_refreshed");
        let mut response = send(Some(&value))?;
        if rejection::inspect(&mut response, &changes, &value)?.is_some() {
            cache::shared().pause(self.scope, cache::Pause::References);
        }
        Ok(response)
    }
}

fn event(outcome: &'static str) {
    super::diagnostic_event(json!({"event":"provider_image_upload", "outcome":outcome}));
}

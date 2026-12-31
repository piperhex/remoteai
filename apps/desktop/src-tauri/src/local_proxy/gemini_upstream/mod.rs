//! Native GenerateContent transport with Responses-compatible output events.

mod antigravity;
mod continuation;
mod framing;
mod grounding;
pub(super) mod gui_generated_image;
mod history;
mod image_data;
mod managed_images;
mod managed_schema;
mod media;
mod request;
mod request_options;
mod response;
mod stream;
mod url;

#[cfg(test)]
mod correctness_tests;
#[cfg(test)]
mod http_tests;
#[cfg(test)]
mod signature_tests;
#[cfg(test)]
mod stream_tests;
#[cfg(test)]
mod tests;

use serde_json::Value;
use std::io::Cursor;
use tiny_http::Method;

use super::request_error::{Problem, RequestError, Stage};
use super::{CodexToolContext, UpstreamBody, UpstreamPayload};
use crate::models::ProviderProfile;

const GENERATED_CALL_PREFIX: &str = "gemini_call_";

#[derive(Debug, thiserror::Error)]
enum BridgeError {
    #[error("The request contains unsupported message content")]
    UnsupportedContent,
    #[error("A tool call or result contains invalid arguments")]
    InvalidToolCall,
    #[error("The generated arguments violate the original tool schema")]
    RejectedToolArguments,
    #[error("An attached image or file uses an unsupported format")]
    InvalidMedia,
    #[error("The model name or service address is invalid")]
    InvalidEndpoint,
    #[error(transparent)]
    Detailed(RequestError),
    #[error("The selected service cannot apply the requested search restrictions")]
    UnsupportedSearchOptions,
    #[error("Generation settings must request exactly one response candidate")]
    UnsupportedGenerationOptions,
    #[error("The previous response is unavailable. Resend the conversation history or start a new conversation.")]
    MissingHistory,
    #[error("The selected service cannot enforce this tool choice, call limit, or serial tool execution")]
    UnsupportedToolOptions,
}

impl BridgeError {
    fn detail(self) -> RequestError {
        match self {
            Self::Detailed(error) => error,
            Self::InvalidToolCall => RequestError::new(Stage::Gemini, Problem::InvalidTool),
            Self::RejectedToolArguments => RequestError::invalid_generated_arguments(Stage::Gemini),
            Self::UnsupportedContent => {
                RequestError::new(Stage::Gemini, Problem::UnsupportedResponseContent)
            }
            _ => RequestError::new(Stage::Gemini, Problem::InvalidEvent),
        }
    }
}

struct Context {
    model: String,
    managed: Option<antigravity::Compatibility>,
    tools: CodexToolContext,
    scope: Option<continuation::Scope>,
    streaming: bool,
    previous: Option<history::Snapshot>,
}

impl Context {
    // Only Claude through Antigravity needs matching tool_use IDs from prior Gemini turns.
    fn keep_synthetic_ids(&self) -> bool {
        self.managed.is_some() && self.model.starts_with("claude-")
    }

    fn response_metadata(&self) -> Option<Value> {
        self.managed
            .as_ref()
            .filter(|options| options.search_disabled)
            .map(|_| serde_json::json!({"remoteai_native_search": "disabled_mixed_tools"}))
    }

    fn checks(&self) -> managed_schema::Checks {
        self.managed
            .as_ref()
            .map(|options| options.checks.clone())
            .unwrap_or_default()
    }
}

pub(super) fn forward(
    method: &Method,
    headers: &[(String, String)],
    body: Vec<u8>,
    provider: &ProviderProfile,
) -> Result<UpstreamPayload, String> {
    if crate::antigravity_accounts::is_id(&provider.id) {
        return Err("client.officialAccounts.signInRequired".into());
    }
    forward_with_transport(
        ManagedRequest {
            method,
            url: "/v1/responses",
            headers,
            body,
            provider,
        },
        None,
    )
}

pub(super) struct ManagedRequest<'a> {
    pub method: &'a Method,
    pub url: &'a str,
    pub headers: &'a [(String, String)],
    pub body: Vec<u8>,
    pub provider: &'a ProviderProfile,
}

pub(super) use crate::antigravity_accounts::models::is_image_model;

pub(super) fn forward_managed(
    mut request: ManagedRequest<'_>,
    credentials: &crate::antigravity_accounts::Credentials,
) -> Result<UpstreamPayload, String> {
    if super::is_image_generation_endpoint(super::request_path(request.url)) {
        return managed_images::generate(request, credentials);
    }
    if super::is_anthropic_messages_endpoint(super::request_path(request.url)) {
        let input: Value = serde_json::from_slice(&request.body)
            .map_err(|_| "client.officialAccounts.invalidRequest")?;
        let model = super::requested_model(&input).unwrap_or(&request.provider.model);
        let mut body = super::anthropic_to_responses(&input, model);
        // Do not apply the Codex model aliases or convert Claude's "max" into "xhigh".
        body["model"] = Value::from(model);
        if input.pointer("/thinking/type").and_then(Value::as_str) != Some("disabled") {
            if let Some(effort) = input
                .pointer("/output_config/effort")
                .and_then(Value::as_str)
            {
                body["reasoning"]["effort"] = Value::from(effort);
            }
        }
        request.body =
            serde_json::to_vec(&body).map_err(|_| "client.officialAccounts.invalidRequest")?;
        let payload = forward_with_transport(request, Some(credentials))?;
        return super::convert_responses_payload(
            payload,
            input["stream"].as_bool().unwrap_or(false),
            model,
        );
    }
    if !matches!(
        super::request_path(request.url),
        "/responses" | "/v1/responses"
    ) {
        return Err("client.officialAccounts.invalidRequest".into());
    }
    forward_with_transport(request, Some(credentials))
}

fn forward_with_transport(
    request: ManagedRequest<'_>,
    credentials: Option<&crate::antigravity_accounts::Credentials>,
) -> Result<UpstreamPayload, String> {
    let ManagedRequest {
        method,
        headers,
        body,
        provider,
        ..
    } = request;
    if *method != Method::Post {
        return Err("Content generation requests must use POST".into());
    }
    let mut input: Value = serde_json::from_slice(&body)
        .map_err(|error| RequestError::json(Stage::Request, &error).wire())?;
    if !input.is_object() {
        return Err("The request body must be a JSON object".into());
    }
    let model = super::selected_provider_model(&input, provider);
    let (model, variant) = if credentials.is_some() {
        crate::antigravity_accounts::models::resolve(provider, &input, model)?
    } else {
        (model, None)
    };
    if variant.is_some() {
        // The ID already sets the budget. A second Gemini thinkingLevel can contradict it.
        if let Some(reasoning) = input.get_mut("reasoning").and_then(Value::as_object_mut) {
            reasoning.remove("effort");
        }
    }
    let mut context = Context {
        managed: credentials.map(|_| antigravity::Compatibility::default()),
        scope: continuation::Scope::new(provider, headers, &model),
        tools: CodexToolContext::default(),
        model,
        streaming: input["stream"].as_bool().unwrap_or(false),
        previous: None,
    };
    // Image generation is a single prompt. Do not forward workspace metadata,
    // past tool results or unrelated user messages as part of the image prompt.
    if let Some(credentials) = credentials.filter(|_| is_image_model(&context.model)) {
        let prompt = match &input["input"] {
            Value::Array(items) => items
                .iter()
                .rev()
                .find(|v| v["role"] == "user")
                .map(|v| &v["content"])
                .unwrap_or(&Value::Null),
            value => value,
        };
        let parts = media::parts(prompt).map_err(|e| e.to_string())?;
        return managed_images::send(
            credentials,
            &context.model,
            &serde_json::json!({"role":"user","parts":parts}),
            managed_images::Target::Responses {
                stream: context.streaming,
            },
        );
    }
    context.previous =
        history::restore(&input, context.scope.as_ref()).map_err(|error| error.to_string())?;
    context.tools = history::request_tools(&input, &context);
    let mut body = request::convert(&input, &context).map_err(|error| error.to_string())?;
    super::provider_request_options::body(&mut body, provider);
    request_options::validate(&body).map_err(|error| error.to_string())?;
    let response = if let Some(credentials) = credentials {
        context.managed = match antigravity::prepare(&mut body) {
            Ok(options) => Some(options),
            Err(problem) => {
                return Ok(super::json_payload(
                    400,
                    serde_json::json!({"error":{
                        "type":"invalid_request_error","code":"invalid_tool_schema","param":"tools",
                        "reason":problem.to_string(),"message":"client.officialAccounts.invalidRequest"
                    }}),
                ));
            }
        };
        let wire_model = variant.as_deref().unwrap_or(&context.model);
        antigravity::send(&body, credentials, wire_model, context.streaming)?
    } else {
        send(&body, headers, provider, &context)?
    };
    let pending = history::Pending::new(&context, &body);
    receive(response, context, pending)
}

fn send(
    body: &Value,
    headers: &[(String, String)],
    provider: &ProviderProfile,
    context: &Context,
) -> Result<super::ReqwestResponse, String> {
    let endpoint = url::endpoint(provider, &context.model, context.streaming)
        .map_err(|error| error.to_string())?;
    let client = super::http_client()?;
    let headers = headers
        .iter()
        .filter(|(name, _)| !name.eq_ignore_ascii_case("x-goog-api-key"))
        .cloned()
        .collect::<Vec<_>>();
    let target = super::image_upload::ProviderRequest {
        provider,
        headers: &headers,
        url: &endpoint,
    };
    target.send(
        super::image_upload::Body::Gemini(body),
        || {
            let request = super::apply_forward_headers(client.post(&endpoint), &headers, true);
            let request = if provider.api_key.trim().is_empty() {
                request
            } else {
                request.header("x-goog-api-key", provider.api_key.trim())
            };
            super::provider_request_options::headers(request, provider)
        },
        "Content generation request failed",
    )
}

fn receive(
    response: super::ReqwestResponse,
    context: Context,
    pending: Option<history::Pending>,
) -> Result<UpstreamPayload, String> {
    framing::receive(response, context, pending)
}

fn buffered(
    bytes: &[u8],
    context: &Context,
    pending: Option<history::Pending>,
) -> Result<UpstreamBody, String> {
    let value: Value = serde_json::from_slice(bytes)
        .map_err(|error| RequestError::json(Stage::Gemini, &error).wire())?;
    let value = antigravity::unwrap(&value);
    let chat = match response::to_chat(value, context) {
        Ok(chat) => chat,
        Err(BridgeError::RejectedToolArguments) if context.streaming => {
            framing::rejection_event(&value["usageMetadata"])
        }
        Err(error) => return Err(error.detail().wire()),
    };
    if context.streaming {
        let mut chunk = chat.clone();
        if let Some(choice) = chunk.pointer_mut("/choices/0") {
            choice["delta"] = choice["message"].take();
        }
        let reader = Cursor::new(format!("data: {chunk}\n\ndata: [DONE]\n\n").into_bytes());
        let reader = framing::chat_stream(reader, context);
        if chat.get("error").is_none() {
            capture_buffered(pending, reader.response_id(), value, &chat);
        }
        return Ok(UpstreamBody::Streaming(Box::new(reader)));
    }
    let mut response = super::chat_to_responses_json(&chat, &context.tools, None);
    if let Some(metadata) = context.response_metadata() {
        response["metadata"] = metadata;
    }
    capture_buffered(
        pending,
        response["id"].as_str().unwrap_or_default(),
        value,
        &chat,
    );
    serde_json::to_vec(&response)
        .map(UpstreamBody::Buffered)
        .map_err(|_| RequestError::new(Stage::Gemini, Problem::Encode).wire())
}

fn capture_buffered(pending: Option<history::Pending>, id: &str, native: &Value, chat: &Value) {
    let Some(pending) = pending else { return };
    if native["candidates"][0]["finishReason"] != "STOP" {
        return;
    }
    pending.bind(id);
    let parts = native["candidates"][0]["content"]["parts"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let calls = chat["choices"][0]["message"]["tool_calls"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    pending.capture(parts, calls);
}

//! Detect response framing before adapting events or collecting a bounded JSON reply.
use super::{history, Context};
use crate::local_proxy::{
    chat_bridge_response::{completed_response, read_response, sniff},
    forwarded_response_headers, status_ok, ChatSseReader, ReqwestResponse, UpstreamBody,
    UpstreamPayload, INVALID_TOOL_CALL,
};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read};

pub(super) fn receive(
    mut response: ReqwestResponse,
    context: Context,
    pending: Option<history::Pending>,
) -> Result<UpstreamPayload, String> {
    let status = response.status().as_u16();
    let mut response_headers = forwarded_response_headers(response.headers());
    if context
        .managed
        .as_ref()
        .is_some_and(|options| options.search_disabled)
    {
        response_headers.push((
            "x-remoteai-native-search".into(),
            "disabled_mixed_tools".into(),
        ));
    }
    let mut content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let body = if !status_ok(status) {
        let bytes = read_response(response)?;
        if let Some(json) = responses_error(&context, &bytes) {
            content_type = Some("application/json; charset=utf-8".into());
            UpstreamBody::Buffered(json)
        } else {
            UpstreamBody::Buffered(bytes)
        }
    } else {
        if context.streaming {
            response.select_streaming(true);
        }
        let (sse, mut reader) = sniff(response)?;
        reader.get_mut().1.get_mut().select_streaming(sse);
        let body = if sse {
            from_events(reader, &context, pending)?
        } else {
            super::buffered(&read_response(reader)?, &context, pending)?
        };
        content_type = Some(
            if context.streaming {
                "text/event-stream; charset=utf-8"
            } else {
                "application/json; charset=utf-8"
            }
            .into(),
        );
        body
    };
    Ok(UpstreamPayload {
        status,
        content_type,
        response_headers,
        body,
        token_usage_account: None,
        token_usage_service_tier: Some("default".into()),
    })
}

// Antigravity can return a JSON error under text/event-stream. Codex's
// WebSocket error decoder expects a string code and otherwise keeps waiting.
fn responses_error(context: &Context, bytes: &[u8]) -> Option<Vec<u8>> {
    context.managed.as_ref()?;
    let mut value: serde_json::Value = serde_json::from_slice(bytes).ok()?;
    normalize_error(&mut value)?;
    serde_json::to_vec(&value).ok()
}

pub(super) fn normalize_error(value: &mut serde_json::Value) -> Option<()> {
    let error = value.get_mut("error")?.as_object_mut()?;
    let code = error.get("code")?.as_u64()?;
    error.insert("code".into(), code.to_string().into());
    Some(())
}

pub(super) fn rejection_event(usage: &Value) -> Value {
    json!({
        "error": {
            "type": INVALID_TOOL_CALL,
            "message": super::BridgeError::RejectedToolArguments.detail().wire()
        },
        "usage": super::response::usage(usage)
    })
}

pub(super) fn chat_stream<R: BufRead>(source: R, context: &Context) -> ChatSseReader<R> {
    ChatSseReader::new(source, context.model.clone(), context.tools.clone(), None)
        .with_managed_tool_checks(context.managed.is_some())
        .with_response_metadata(context.response_metadata())
}

fn from_events(
    reader: impl Read + Send + 'static,
    context: &Context,
    pending: Option<history::Pending>,
) -> Result<UpstreamBody, String> {
    let native =
        super::stream::GenerateContentReader::new(BufReader::new(reader), context.scope.clone())
            .with_checks(context.checks())
            .with_history(pending.clone());
    let reader = chat_stream(BufReader::new(native), context);
    if let Some(pending) = pending {
        pending.bind(reader.response_id());
    }
    if context.streaming {
        return Ok(UpstreamBody::Streaming(Box::new(reader)));
    }
    let response = completed_response(reader)?;
    if context.managed.is_some() && response["error"]["type"] == INVALID_TOOL_CALL {
        return Err(super::BridgeError::RejectedToolArguments.detail().wire());
    }
    serde_json::to_vec(&response)
        .map(UpstreamBody::Buffered)
        .map_err(|_| super::RequestError::new(super::Stage::Gemini, super::Problem::Encode).wire())
}

#[cfg(test)]
#[path = "framing_tests.rs"]
mod tests;

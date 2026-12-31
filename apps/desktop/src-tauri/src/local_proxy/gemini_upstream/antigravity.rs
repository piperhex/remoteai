//! Antigravity carries GenerateContent inside a project-scoped envelope.
use crate::antigravity_accounts::{Credentials, USER_AGENT};
use serde_json::{json, Value};

pub(super) fn send(
    body: &Value,
    credentials: &Credentials,
    model: &str,
    streaming: bool,
) -> Result<crate::local_proxy::ReqwestResponse, String> {
    send_to(body, credentials, model, streaming, credentials.endpoint())
}

fn send_to(
    body: &Value,
    credentials: &Credentials,
    model: &str,
    streaming: bool,
    base: &str,
) -> Result<crate::local_proxy::ReqwestResponse, String> {
    let action = if streaming {
        "streamGenerateContent?alt=sse"
    } else {
        "generateContent"
    };
    let endpoint = format!("{base}/v1internal:{action}");
    let payload = json!({
        "project": credentials.project, "model": model, "request": body,
        "requestId": format!("agent-{}", uuid::Uuid::new_v4()),
        "userAgent":"antigravity", "requestType":"agent"
    });
    let client = super::super::http_client()?;
    // Do not forward incoming CLI authorization or API-key headers to Google.
    super::super::send_with_timeout_retries(
        || {
            client
                .post(&endpoint)
                .bearer_auth(&credentials.access_token)
                .header("User-Agent", USER_AGENT)
                .json(&payload)
        },
        "client.antigravity.networkFailed",
    )
}

#[derive(Default)]
pub(super) struct Compatibility {
    pub(super) checks: super::managed_schema::Checks,
    pub(super) search_disabled: bool,
}

pub(super) fn prepare(
    request: &mut Value,
) -> Result<Compatibility, super::managed_schema::InvalidSchema> {
    let mut applied = Compatibility::default();
    // Older desktop catalogs may still introduce a non-Codex model as Codex.
    // Match only the entire generated first part, never custom or user text.
    if let Some(first) = request.pointer_mut("/systemInstruction/parts/0/text") {
        if first.as_str() == Some(crate::providers::CODEX_BASE_INSTRUCTIONS) {
            *first = json!(crate::providers::ANTIGRAVITY_BASE_INSTRUCTIONS);
        }
    }
    // Antigravity accepts the protobuf schema field, not the public API JSON-schema alias.
    for declaration in request
        .get_mut("tools")
        .and_then(Value::as_array_mut)
        .into_iter()
        .flatten()
        .filter_map(|tool| {
            tool.get_mut("functionDeclarations")
                .and_then(Value::as_array_mut)
        })
        .flatten()
    {
        applied.checks.prepare(declaration)?;
    }
    // Managed Antigravity rejects combining native search and client functions,
    // even with includeServerSideToolInvocations. Keep standalone search intact.
    if let Some(tools) = request.get_mut("tools").and_then(Value::as_array_mut) {
        if tools.iter().any(|tool| {
            tool["functionDeclarations"]
                .as_array()
                .is_some_and(|items| !items.is_empty())
        }) {
            tools.retain_mut(|tool| {
                let Some(fields) = tool.as_object_mut() else {
                    return true;
                };
                if fields.remove("googleSearch").is_some() {
                    applied.search_disabled = true;
                    return !fields.is_empty();
                }
                true
            });
        }
    }
    if applied.search_disabled {
        crate::local_proxy::diagnostic_event(json!({
            "event":"antigravity_native_search_disabled", "reason":"mixed_tools"
        }));
    }
    Ok(applied)
}

pub(super) fn unwrap(value: &Value) -> &Value {
    if value.get("error").is_some() {
        return value;
    }
    value
        .get("response")
        .filter(|response| response.is_object())
        .unwrap_or(value)
}

#[cfg(test)]
#[path = "antigravity_tests.rs"]
mod tests;

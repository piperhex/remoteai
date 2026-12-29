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
    let payload = envelope(body, model, &credentials.project);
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

pub(super) fn envelope(body: &Value, model: &str, project: &str) -> Value {
    let mut request = body.clone();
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
        if let Some(schema) = declaration
            .as_object_mut()
            .and_then(|value| value.remove("parametersJsonSchema"))
        {
            declaration["parameters"] = schema;
        }
    }
    json!({"project":project, "model":model, "requestId":format!("agent-{}", uuid::Uuid::new_v4()),
        "userAgent":"antigravity", "requestType":"agent", "request":request})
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

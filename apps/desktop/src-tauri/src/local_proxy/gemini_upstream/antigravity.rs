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
        if let Some(mut schema) = declaration
            .as_object_mut()
            .and_then(|value| value.remove("parametersJsonSchema"))
        {
            adapt_schema(&mut schema);
            declaration["parameters"] = schema;
        }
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
                fields.remove("googleSearch").is_none() || !fields.is_empty()
            });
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

// Google Schema.type is an enum, while JSON Schema allows a list of types.
fn adapt_schema(schema: &mut Value) {
    let Some(obj) = schema.as_object_mut() else {
        return;
    };
    // The managed Schema proto rejects these JSON Schema keywords. Keep
    // string discriminators in the supported enum form. The tool still
    // validates its original schema, including array uniqueness, locally.
    obj.remove("uniqueItems");
    if let Some(Value::String(tag)) = obj.remove("const") {
        obj.insert("enum".into(), json!([tag]));
        obj.entry("type").or_insert(json!("string"));
    }
    if let Some(types) = obj.get("type").and_then(Value::as_array).cloned() {
        let mut variants = Vec::new();
        for t in types {
            if t == "null" {
                obj.insert("nullable".into(), json!(true));
            } else if t.is_string() && !variants.contains(&t) {
                variants.push(t);
            }
        }
        obj.remove("type");
        match variants.len() {
            0 => {
                obj.insert("type".into(), json!("null"));
            }
            1 => {
                obj.insert("type".into(), variants.remove(0));
            }
            _ => {
                obj.entry("anyOf").or_insert_with(|| {
                    Value::Array(variants.into_iter().map(|v| json!({"type":v})).collect())
                });
            }
        }
    }
    for key in ["properties", "defs", "$defs"] {
        if let Some(fields) = obj.get_mut(key).and_then(Value::as_object_mut) {
            fields.values_mut().for_each(adapt_schema);
        }
    }
    for key in ["anyOf", "oneOf", "allOf", "prefixItems"] {
        if let Some(items) = obj.get_mut(key).and_then(Value::as_array_mut) {
            items.iter_mut().for_each(adapt_schema);
        }
    }
    for key in ["items", "additionalProperties", "not"] {
        if let Some(child) = obj.get_mut(key) {
            adapt_schema(child);
        }
    }
}

#[cfg(test)]
#[path = "antigravity_tests.rs"]
mod tests;

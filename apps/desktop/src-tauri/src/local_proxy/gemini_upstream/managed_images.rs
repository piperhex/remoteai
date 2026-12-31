//! Managed image models return inline image parts, which cannot pass through chat deltas.
use super::{antigravity, response, ManagedRequest, UpstreamBody, UpstreamPayload};
use crate::{antigravity_accounts::Credentials, local_proxy as proxy};
use serde_json::{json, Value};
use std::io::{Cursor, Read};

const IMAGE_MODELS: [&str; 2] = ["gemini-3.1-flash-image", "gemini-nano-banana-3"];
pub(super) fn supports(model: &str) -> bool {
    IMAGE_MODELS.contains(&model)
}
fn invalid(message: &str) -> UpstreamPayload {
    proxy::json_payload(
        400,
        json!({"error":{"code":"invalid_request_error","message":message}}),
    )
}

pub(super) fn generate(
    req: ManagedRequest<'_>,
    cred: &Credentials,
) -> Result<UpstreamPayload, String> {
    let Ok(input) = serde_json::from_slice::<Value>(&req.body) else {
        return Ok(invalid("Expected a JSON image request"));
    };
    let Some(prompt) = input["prompt"].as_str().filter(|s| !s.trim().is_empty()) else {
        return Ok(invalid("Missing image prompt"));
    };
    if *req.method != tiny_http::Method::Post
        || input.get("n").is_some_and(|v| v != 1)
        || input
            .get("response_format")
            .is_some_and(|v| v != "b64_json")
        || input["stream"] == true
    {
        return Ok(invalid("Expected one non-streaming base64 image"));
    }
    let requested = input["model"].as_str().unwrap_or_default();
    let Some(model) = choose(requested, &req.provider.models) else {
        return Ok(invalid("No matching Antigravity image model available"));
    };
    let content = json!({"role":"user","parts":[{"text":prompt}]});
    send(cred, model, &content, None)
}
fn choose(requested: &str, models: &[String]) -> Option<&'static str> {
    let available = |m: &&str| models.iter().any(|s| s == *m);
    if requested.is_empty() || matches!(requested, "gpt-image-1" | "gpt-image-1.5" | "gpt-image-2")
    {
        IMAGE_MODELS.into_iter().find(available)
    } else {
        IMAGE_MODELS
            .into_iter()
            .find(|m| *m == requested && available(m))
    }
}

pub(super) fn send(
    cred: &Credentials,
    model: &str,
    content: &Value,
    chat: Option<bool>,
) -> Result<UpstreamPayload, String> {
    if content["role"] != "user"
        || !content["parts"].as_array().is_some_and(|parts| {
            parts.iter().any(|p| p["text"].is_string())
                && parts
                    .iter()
                    .all(|p| p["text"].is_string() || p["inlineData"].is_object())
        })
    {
        return Ok(invalid(
            "Send a new image prompt with optional reference images",
        ));
    }
    let body =
        json!({"contents":[content],"generationConfig":{"responseModalities":["TEXT","IMAGE"]}});
    let upstream = antigravity::send(&body, cred, model, false)?;
    let status = upstream.status().as_u16();
    let bytes = proxy::chat_bridge_response::read_response(upstream.take(48 * 1024 * 1024 + 1))?;
    if bytes.len() > 48 * 1024 * 1024 {
        return Err("Image response exceeds 48 MiB".into());
    }
    if !proxy::status_ok(status) {
        let mut value: Value = serde_json::from_slice(&bytes).unwrap_or_else(
            |_| json!({"error":{"message":format!("Image service returned HTTP {status}")}}),
        );
        if let Some(code) = value["error"]["code"].as_u64() {
            value["error"]["code"] = json!(code.to_string());
        }
        return Ok(proxy::json_payload(status, value));
    }
    let value: Value = serde_json::from_slice(&bytes).map_err(|_| "Invalid image response")?;
    Ok(convert(antigravity::unwrap(&value), model, chat))
}

fn convert(value: &Value, model: &str, chat: Option<bool>) -> UpstreamPayload {
    let candidate = &value["candidates"][0];
    if candidate["finishReason"] != "STOP" {
        return invalid("The image model did not complete generation");
    }
    let mut output = vec![];
    let mut data = vec![];
    for part in candidate["content"]["parts"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|p| p["thought"] != true)
    {
        let inline = &part["inlineData"];
        if let Some(text) = part["text"].as_str().filter(|t| !t.trim().is_empty()) {
            output.push(json!({"type":"message","role":"assistant","id":format!("msg_{}",uuid::Uuid::new_v4()),"status":"completed","content":[{"type":"output_text","text":text,"annotations":[]}]}));
            continue;
        }
        let format = match inline["mimeType"].as_str() {
            Some("image/png") => "png",
            Some("image/jpeg") => "jpeg",
            Some("image/webp") => "webp",
            _ => return invalid("Unsupported image format"),
        };
        let Some(image) = inline["data"].as_str().filter(|s| !s.is_empty()) else {
            return invalid("Empty image response");
        };
        if chat.is_none() {
            data.push(json!({"b64_json":image}));
        } else {
            output.push(json!({"id":format!("ig_{}",uuid::Uuid::new_v4()),"type":"image_generation_call","status":"completed","result":image,"output_format":format}));
        }
    }
    let Some(stream) = chat else {
        if data.is_empty() {
            return invalid("The model returned no image");
        };
        return proxy::json_payload(200, json!({"created":proxy::unix_now(),"data":data}));
    };
    if output.is_empty() {
        return invalid("No visible image or text in response");
    }
    let id = proxy::response_id();
    let mut result = json!({"id":id,"object":"response","model":model,"created_at":proxy::unix_now(),"status":"completed","output":output});
    if let Some(usage) =
        proxy::chat_usage_to_responses_usage(&response::usage(&value["usageMetadata"]))
    {
        result["usage"] = usage;
    }
    if !stream {
        return proxy::json_payload(200, result);
    }
    let mut events = proxy::response_start_sse(&id, model);
    for (i, item) in output.iter().enumerate() {
        let mut start = json!({"id":item["id"],"type":item["type"],"status":"in_progress"});
        if item["type"] == "message" {
            start["role"] = json!("assistant");
            start["content"] = json!([]);
        }
        for (event, entry) in [
            ("response.output_item.added", &start),
            ("response.output_item.done", item),
        ] {
            proxy::push_sse(
                &mut events,
                event,
                json!({"type":event,"output_index":i,"item":entry}),
            );
        }
    }
    proxy::push_sse(
        &mut events,
        "response.completed",
        json!({"type":"response.completed","response":result}),
    );
    events.push_str("data: [DONE]\n\n");
    let mut payload = proxy::json_payload(200, Value::Null);
    payload.content_type = Some("text/event-stream; charset=utf-8".into());
    payload.body = UpstreamBody::Streaming(Box::new(Cursor::new(events.into_bytes())));
    payload
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_select_an_available_image_model() {
        let models = vec!["claude-opus-5-5".into(), IMAGE_MODELS[1].into()];
        assert_eq!(choose("gpt-image-2", &models), Some(IMAGE_MODELS[1]));
        assert_eq!(choose(IMAGE_MODELS[0], &models), None);
        assert_eq!(choose("gpt-image-2", &[]), None);
        assert_eq!(choose("unknown", &models), None);
    }
    #[test]
    fn inline_image_reaches_both_routes_without_thoughts() {
        let value = json!({"candidates":[{"finishReason":"STOP","content":{"parts":[{"thought":true,"text":"private"},{"inlineData":{"mimeType":"image/jpeg","data":"YWJj"}}]}}]});
        let UpstreamBody::Buffered(bytes) = convert(&value, IMAGE_MODELS[0], None).body else {
            panic!()
        };
        assert_eq!(
            serde_json::from_slice::<Value>(&bytes).unwrap()["data"][0]["b64_json"],
            "YWJj"
        );
        let UpstreamBody::Streaming(mut reader) = convert(&value, IMAGE_MODELS[1], Some(true)).body
        else {
            panic!()
        };
        let mut s = String::new();
        reader.read_to_string(&mut s).unwrap();
        assert!(!s.contains("private"));
        assert!(s.contains("response.completed"));
        assert!(s.contains("image_generation_call"));
        assert!(s.contains("YWJj"));
    }
    #[test]
    fn blocked_images_are_not_successes() {
        let value = json!({"candidates":[{"finishReason":"SAFETY"}]});
        assert_eq!(convert(&value, IMAGE_MODELS[0], None).status, 400);
    }
}

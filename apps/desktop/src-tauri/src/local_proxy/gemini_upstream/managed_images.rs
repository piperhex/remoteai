//! Managed image models return inline image parts, which cannot pass through chat deltas.
use super::{
    antigravity, image_data, media, response, ManagedRequest, UpstreamBody, UpstreamPayload,
};
use crate::{
    antigravity_accounts::{models::IMAGE_MODELS, Credentials},
    local_proxy as proxy,
};
use serde_json::{json, Value};
use std::io::{Cursor, Read};

const MAX_RESPONSE_BYTES: usize = 48 * 1024 * 1024;

#[derive(Clone, Copy)]
pub(super) enum Target {
    Responses { stream: bool },
    Images { format: Option<image::ImageFormat> },
}

fn invalid(param: &str) -> UpstreamPayload {
    proxy::json_payload(
        400,
        json!({"error":{
            "type":"invalid_request_error","code":"invalid_request_error",
            "message":"client.imageGeneration.invalid","param":param
        }}),
    )
}

fn failed() -> UpstreamPayload {
    proxy::json_payload(
        502,
        json!({"error":{
            "code":"invalid_image_response","message":"client.imageGeneration.failed"
        }}),
    )
}

// Only accept options whose effect we can guarantee. PNG/JPEG/WebP conversion
// is local and independent of the encoding selected by the upstream.
fn options(input: &Value) -> Result<Target, &str> {
    let mut format = None;
    for (key, value) in input.as_object().ok_or("body")? {
        match key.as_str() {
            "prompt" | "images" => {}
            "model" if value.is_string() => {}
            "n" if value == 1 => {}
            "response_format" if value == "b64_json" => {}
            "stream" if value == false => {}
            "size" | "quality" | "background" | "moderation" if value == "auto" => {}
            "output_format" => {
                format = Some(
                    value
                        .as_str()
                        .and_then(image_data::requested)
                        .ok_or("output_format")?,
                );
            }
            "model" | "size" | "quality" | "background" | "moderation" | "output_compression"
            | "mask" | "style" | "n" | "stream" | "response_format" => return Err(key),
            _ => return Err("body"),
        }
    }
    Ok(Target::Images { format })
}

fn prompt_parts(input: &Value, edit: bool) -> Result<Vec<Value>, &'static str> {
    let prompt = input["prompt"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or("prompt")?;
    let mut parts = vec![json!({"text":prompt})];
    if let Some(images) = input.get("images") {
        for reference in images.as_array().ok_or("images")? {
            let Some(url) = reference.get("image_url").and_then(Value::as_str) else {
                return Err("images");
            };
            if reference.as_object().is_none_or(|fields| fields.len() != 1) {
                return Err("images");
            }
            let image = json!({"type":"input_image","image_url":url});
            parts.extend(media::parts(&image).map_err(|_| "images")?);
        }
    }
    if edit && parts.len() == 1 {
        return Err("images");
    }
    Ok(parts)
}

pub(super) fn generate(
    req: ManagedRequest<'_>,
    cred: &Credentials,
) -> Result<UpstreamPayload, String> {
    if *req.method != tiny_http::Method::Post {
        return Ok(invalid("method"));
    }
    let Ok(input) = serde_json::from_slice::<Value>(&req.body) else {
        return Ok(invalid("body"));
    };
    let target = match options(&input) {
        Ok(target) => target,
        Err(param) => return Ok(invalid(param)),
    };
    let edit = proxy::request_path(req.url).ends_with("/edits");
    let parts = match prompt_parts(&input, edit) {
        Ok(parts) => parts,
        Err(param) => return Ok(invalid(param)),
    };
    let requested = input["model"].as_str().unwrap_or_default();
    let Some(model) = choose(requested, &req.provider.models) else {
        return Ok(invalid("model"));
    };
    send(cred, model, &json!({"role":"user","parts":parts}), target)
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
    target: Target,
) -> Result<UpstreamPayload, String> {
    let parts = content["parts"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    if content["role"] != "user"
        || !parts.iter().any(|p| {
            p["text"]
                .as_str()
                .is_some_and(|text| !text.trim().is_empty())
        })
    {
        return Ok(invalid("prompt"));
    }
    if parts.iter().any(|part| {
        !part["text"].is_string() && image_data::read(&part["inlineData"], None).is_none()
    }) {
        return Ok(invalid("images"));
    }
    let body =
        json!({"contents":[content],"generationConfig":{"responseModalities":["TEXT","IMAGE"]}});
    let upstream = antigravity::send(&body, cred, model, false)?;
    let status = upstream.status().as_u16();
    let bytes =
        proxy::chat_bridge_response::read_response(upstream.take(MAX_RESPONSE_BYTES as u64 + 1))?;
    if bytes.len() > MAX_RESPONSE_BYTES {
        return Ok(failed());
    }
    if !proxy::status_ok(status) {
        let mut value: Value = serde_json::from_slice(&bytes).unwrap_or_else(
            |_| json!({"error":{"message":"client.imageGeneration.failed","code":status.to_string()}}),
        );
        super::framing::normalize_error(&mut value);
        return Ok(proxy::json_payload(status, value));
    }
    let Ok(value) = serde_json::from_slice::<Value>(&bytes) else {
        return Ok(failed());
    };
    Ok(convert(antigravity::unwrap(&value), model, target))
}

fn convert(value: &Value, model: &str, target: Target) -> UpstreamPayload {
    let Some([candidate]) = value["candidates"].as_array().map(Vec::as_slice) else {
        return failed();
    };
    if candidate["finishReason"] != "STOP" {
        return invalid("prompt");
    }
    let mut output = Vec::new();
    let mut image = None;
    let parts = candidate["content"]["parts"]
        .as_array()
        .into_iter()
        .flatten();
    for part in parts.filter(|part| part["thought"] != true) {
        if let Some(inline) = part.get("inlineData") {
            match target {
                Target::Images { format } => {
                    if image.is_some() {
                        return failed();
                    }
                    let Some(generated) = image_data::read(inline, format) else {
                        return failed();
                    };
                    image = Some(generated);
                }
                Target::Responses { .. } => {
                    let Some(generated) = image_data::read(inline, None) else {
                        return failed();
                    };
                    output.push(json!({
                        "id":format!("ig_{}",uuid::Uuid::new_v4()),"type":"image_generation_call",
                        "status":"completed","result":generated.data,"output_format":generated.format
                    }));
                }
            }
        } else if let Some(text) = part["text"].as_str().filter(|text| !text.trim().is_empty()) {
            output.push(json!({
                "type":"message","role":"assistant","id":format!("msg_{}",uuid::Uuid::new_v4()),
                "status":"completed","content":[{"type":"output_text","text":text,"annotations":[]}]
            }));
        }
    }
    let Target::Responses { stream } = target else {
        let Some(image) = image else { return failed() };
        return proxy::json_payload(
            200,
            json!({
                "created":proxy::unix_now(),"data":[{"b64_json":image.data}],"output_format":image.format
            }),
        );
    };
    if output.is_empty() {
        return failed();
    }
    chat_response(value, model, output, stream)
}

fn chat_response(value: &Value, model: &str, output: Vec<Value>, stream: bool) -> UpstreamPayload {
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
#[path = "managed_images_tests.rs"]
mod tests;

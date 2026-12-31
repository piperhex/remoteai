//! The desktop CLI ignores standalone image_generation_call output items. Return a
//! local Markdown preview only on the GUI route. External clients retain native output.
use crate::local_proxy as proxy;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{
    io::{Cursor, Write},
    path::Path,
};

pub(crate) fn prepare(body: &[u8]) -> Option<(Vec<u8>, bool)> {
    let mut input = serde_json::from_slice::<Value>(body).ok()?;
    if !super::managed_images::supports(input["model"].as_str()?) {
        return None;
    }
    let stream = input["stream"] == true;
    input["stream"] = json!(false);
    Some((serde_json::to_vec(&input).ok()?, stream))
}

fn save(root: &Path, item: &Value) -> Result<String, String> {
    let error = || "client.imageGeneration.failed".to_owned();
    let bytes = STANDARD
        .decode(item["result"].as_str().ok_or_else(error)?)
        .map_err(|_| error())?;
    let ext = match item["output_format"].as_str() {
        Some("jpeg") if bytes.starts_with(&[0xff, 0xd8, 0xff]) => "jpg",
        Some("png") if bytes.starts_with(b"\x89PNG\r\n\x1a\n") => "png",
        Some("webp") if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") => "webp",
        _ => return Err(error()),
    };
    let dir = root.join("generated_images").join("antigravity");
    std::fs::create_dir_all(&dir).map_err(|_| error())?;
    let path = dir.join(format!("{}.{}", uuid::Uuid::new_v4(), ext));
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .map_err(|_| error())?;
    if file.write_all(&bytes).is_err() {
        let _ = std::fs::remove_file(&path);
        return Err(error());
    }
    let url = url::Url::from_file_path(&path).map_err(|_| error())?;
    Ok(format!("![Antigravity]({url})"))
}

pub(crate) fn display(
    payload: &mut proxy::UpstreamPayload,
    root: &Path,
    stream: bool,
) -> Result<(), String> {
    let proxy::UpstreamBody::Buffered(bytes) = &payload.body else {
        return Err("client.imageGeneration.failed".into());
    };
    let mut response: Value =
        serde_json::from_slice(bytes).map_err(|_| "client.imageGeneration.failed")?;
    let mut parts = Vec::new();
    for item in response["output"]
        .as_array()
        .ok_or("client.imageGeneration.failed")?
    {
        if item["type"] == "image_generation_call" {
            parts.push(save(root, item)?)
        } else if let Some(text) = item["content"][0]["text"].as_str() {
            parts.push(text.to_owned())
        }
    }
    let text = parts.join("\n\n");
    let msg = format!("msg_{}", uuid::Uuid::new_v4());
    if !stream {
        response["output"] = json!([{"type":"message","id":msg,"role":"assistant","status":"completed","content":[{"type":"output_text","text":text,"annotations":[]}]}]);
        *payload = proxy::json_payload(200, response);
        return Ok(());
    }
    let id = response["id"]
        .as_str()
        .ok_or("client.imageGeneration.failed")?;
    let model = response["model"]
        .as_str()
        .ok_or("client.imageGeneration.failed")?;
    let mut s = proxy::response_start_sse(id, model);
    s.push_str(&proxy::response_message_start_sse(&msg, 0));
    s.push_str(&proxy::response_text_delta_sse(&msg, 0, &text));
    let metadata = proxy::ChatCompletionMetadata {
        usage: response.get("usage").cloned(),
        ..Default::default()
    };
    s.push_str(&proxy::response_done_sse(
        id,
        model,
        None,
        (&msg, 0, &text),
        "",
        vec![],
        metadata,
    ));
    payload.content_type = Some("text/event-stream; charset=utf-8".into());
    payload.body = proxy::UpstreamBody::Streaming(Box::new(Cursor::new(s.into_bytes())));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn gui_preview_is_a_local_message_without_encoded_image_data() {
        use std::io::Read;
        let root = std::env::temp_dir().join(format!("gui preview {}", uuid::Uuid::new_v4()));
        let png = include_bytes!("../../../icons/32x32.png");
        let encoded = STANDARD.encode(png);
        let mut payload = proxy::json_payload(
            200,
            json!({"id":"resp_1","model":"gemini-nano-banana-3","output":[{"type":"image_generation_call","result":encoded,"output_format":"png"}]}),
        );
        display(&mut payload, &root, true).unwrap();
        let proxy::UpstreamBody::Streaming(mut reader) = payload.body else {
            panic!()
        };
        let mut s = String::new();
        reader.read_to_string(&mut s).unwrap();
        assert!(s.contains("![Antigravity](file://"));
        assert!(s.contains("response.completed"));
        assert!(!s.contains(&encoded));
        let path = std::fs::read_dir(root.join("generated_images/antigravity"))
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        assert_eq!(std::fs::read(&path).unwrap(), png);
        std::fs::remove_dir_all(root).unwrap();
    }
}

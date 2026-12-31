use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};

const API: Target = Target::Images { format: None };
const PNG: &[u8] = include_bytes!("../../../icons/32x32.png");

fn part() -> Value {
    json!({"inlineData":{"mimeType":"image/png","data":STANDARD.encode(PNG)}})
}

fn result(parts: Value) -> Value {
    json!({"candidates":[{"finishReason":"STOP","content":{"parts":parts}}]})
}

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
    let value = result(json!([{"thought":true,"text":"private"},part()]));
    let UpstreamBody::Buffered(bytes) = convert(&value, IMAGE_MODELS[0], API).body else {
        panic!()
    };
    let reply: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(reply["data"][0]["b64_json"], STANDARD.encode(PNG));
    let chat = convert(&value, IMAGE_MODELS[1], Target::Responses { stream: true });
    let UpstreamBody::Streaming(mut reader) = chat.body else {
        panic!()
    };
    let mut s = String::new();
    reader.read_to_string(&mut s).unwrap();
    assert!(!s.contains("private"));
    assert!(s.contains("response.completed"));
    assert!(s.contains("image_generation_call"));
    assert!(s.contains(&STANDARD.encode(PNG)));
}

#[test]
fn blocked_and_malformed_images_are_not_successes() {
    let blocked = json!({"candidates":[{"finishReason":"SAFETY"}]});
    assert_eq!(convert(&blocked, IMAGE_MODELS[0], API).status, 400);
    for value in [
        result(json!([])),
        result(json!([{"text":"no image"}])),
        result(json!([part(), part()])),
        result(json!([{"inlineData":{"mimeType":"image/png","data":"YWJj"}}])),
        result(json!([{"inlineData":{"mimeType":"image/png","data":"%%%"}}])),
        result(json!([{"inlineData":{"mimeType":"image/jpeg","data":STANDARD.encode(PNG)}}])),
        result(json!([{"inlineData":{"mimeType":"image/png","data":STANDARD.encode(&PNG[..20])}}])),
        json!({"candidates":[result(json!([part()]))["candidates"][0],{}]}),
    ] {
        assert_eq!(convert(&value, IMAGE_MODELS[0], API).status, 502);
    }
}

#[test]
fn image_options_are_fulfilled_or_rejected_before_dispatch() {
    for input in [
        json!({"size":"1024x1024"}),
        json!({"quality":"high"}),
        json!({"output_format":"gif"}),
        json!({"n":2}),
        json!({"stream":true}),
        json!({"response_format":"url"}),
        json!({"background":"transparent"}),
        json!({"output_compression":50}),
        json!({"style":"natural"}),
    ] {
        let key = input.as_object().unwrap().keys().next().unwrap();
        assert_eq!(options(&input).err(), Some(key.as_str()));
    }
    for output in ["png", "jpeg", "webp"] {
        let target = options(&json!({"n":1,"stream":false,"size":"auto","quality":"auto",
            "response_format":"b64_json","output_format":output}))
        .unwrap();
        let response = convert(&result(json!([part()])), IMAGE_MODELS[0], target);
        let UpstreamBody::Buffered(bytes) = response.body else {
            panic!()
        };
        let reply: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(reply["output_format"], output);
        let bytes = STANDARD
            .decode(reply["data"][0]["b64_json"].as_str().unwrap())
            .unwrap();
        assert_eq!(
            image::guess_format(&bytes).unwrap(),
            image_data::requested(output).unwrap()
        );
        assert_eq!(image::load_from_memory(&bytes).unwrap().width(), 32);
    }
}

#[test]
fn edits_require_a_reference_and_never_ignore_a_mask_or_remote_source() {
    assert!(prompt_parts(&json!({"prompt":"edit"}), true).is_err());
    assert!(options(&json!({"prompt":"edit","mask":"mask"})).is_err());
    let remote =
        json!({"prompt":"edit","images":[{"image_url":"https://example.invalid/reference.png"}]});
    let parts = prompt_parts(&remote, true).unwrap();
    assert!(image_data::read(&parts[1]["inlineData"], None).is_none());
}

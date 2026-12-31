//! Finalize the official Responses request after model selection, tier overrides and Lite repair.
use super::{
    diagnostic_event, diagnostic_request_options_from_value, forwarded_request_service_tier,
    header_value, is_responses_url, json_request_service_tier,
    request_error::{Problem, RequestError, Stage},
    requested_model, responses_lite, OfficialHttpRequest, MAX_CONTINUATION_SCOPE_ID_BYTES,
};
use reqwest::{
    blocking::RequestBuilder,
    header::{self, HeaderValue},
};
use serde_json::{json, Value};
use tiny_http::Method;

pub(super) const INSTALLATION_ID: &str = "x-codex-installation-id";
pub(super) const ROUTING_HINT: &str = "x-codex-routing-hint";
const TURN_METADATA: &str = "x-codex-turn-metadata";

pub(super) enum Prepared {
    Http(
        RequestBuilder,
        Option<Box<super::image_upload::official::Plan>>,
    ),
    WebSocket(super::UpstreamPayload),
}

pub(super) fn prepare(
    mut request: RequestBuilder,
    upstream: &OfficialHttpRequest<'_>,
    account: &str,
    affinity: Option<&super::official_affinity::Affinity>,
) -> Result<(Prepared, Option<String>), RequestError> {
    let headers = upstream.headers;
    let lite = responses_lite::enabled(headers);
    if *upstream.method != Method::Post || !is_responses_url(upstream.url) {
        let tier = forwarded_request_service_tier(upstream.body, headers);
        record(
            &serde_json::from_slice(upstream.body).unwrap_or(Value::Null),
            lite,
        );
        return Ok((
            Prepared::Http(request.body(upstream.body.to_vec()), None),
            tier,
        ));
    }
    let encoding = header_value(headers, "content-encoding")
        .unwrap_or("identity")
        .trim();
    let (body, mut value) = responses_lite::prepare_json(upstream.body, encoding, lite)?;
    record(&value, lite);
    let tier = json_request_service_tier(&value);
    if let Some(id) = installation_id(headers, &value) {
        request = request.header(INSTALLATION_ID, id);
    }
    if let Some(hint) = routing_hint(headers, &value, tier.as_deref()) {
        request = request.header(ROUTING_HINT, hint);
    }
    if let Some(payload) = super::responses_ws::forward(
        super::responses_ws::Target::Official(account),
        &request,
        &value,
        affinity,
    ) {
        return Ok((Prepared::WebSocket(payload), tier));
    }
    if let Some(plan) = super::image_upload::official::Plan::new(upstream.url, &mut value, encoding)
    {
        return Ok((Prepared::Http(request, Some(Box::new(plan))), tier));
    }
    // Already encoded requests retain their original encoding, including repaired Lite turns.
    if responses_lite::is_identity(encoding) && value.is_object() {
        drop(value);
        let compressed = zstd::stream::encode_all(body.as_ref(), 0)
            .map_err(|_| RequestError::new(Stage::Request, Problem::Encode))?;
        request = request
            .header(header::CONTENT_ENCODING, "zstd")
            .body(compressed);
    } else {
        request = request.body(body.into_owned());
    }
    Ok((Prepared::Http(request, None), tier))
}

fn record(value: &Value, lite: bool) {
    diagnostic_event(json!({
        "event": "official_request_prepared", "request": diagnostic_request_options_from_value(value),
        "responsesLite": lite
    }));
}

fn installation_id(headers: &[(String, String)], value: &Value) -> Option<HeaderValue> {
    let metadata = &value["client_metadata"];
    let mut id = header_value(headers, INSTALLATION_ID)
        .and_then(valid_id)
        .or_else(|| header_value(headers, TURN_METADATA).and_then(turn_installation))
        .or_else(|| metadata[INSTALLATION_ID].as_str().and_then(valid_id))
        .or_else(|| metadata[TURN_METADATA].as_str().and_then(turn_installation))?;
    id.set_sensitive(true);
    Some(id)
}

fn turn_installation(raw: &str) -> Option<HeaderValue> {
    #[derive(serde::Deserialize)]
    struct Metadata {
        installation_id: String,
    }
    let metadata = serde_json::from_str::<Metadata>(raw).ok()?;
    valid_id(&metadata.installation_id)
}

fn valid_id(value: &str) -> Option<HeaderValue> {
    let id = value.trim();
    if id.is_empty()
        || id.len() > MAX_CONTINUATION_SCOPE_ID_BYTES
        || !id.bytes().all(|b| b.is_ascii_graphic())
    {
        return None;
    }
    HeaderValue::from_str(id).ok()
}

fn routing_hint(
    headers: &[(String, String)],
    value: &Value,
    tier: Option<&str>,
) -> Option<HeaderValue> {
    if header_value(headers, "x-codex-guardian") == Some("reviewer") {
        return None;
    }
    let model = requested_model(value)?;
    let valid = |s: &str| {
        s.bytes()
            .all(|b| b.is_ascii_graphic() && !matches!(b, b';' | b'='))
    };
    if !valid(model) {
        return None;
    }
    let hint = match tier {
        None | Some("default") => format!("model={model}"),
        Some(tier) if valid(tier) => format!("model={model};tier={tier}"),
        _ => return None,
    };
    HeaderValue::from_str(&hint).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hints_follow_the_final_speed_and_omit_the_default_tier() {
        let value = json!({"model": "gpt-6.3-astra"});
        for (tier, expected) in [
            (None, "model=gpt-6.3-astra"),
            (Some("default"), "model=gpt-6.3-astra"),
            (Some("priority"), "model=gpt-6.3-astra;tier=priority"),
            (Some("ultrafast"), "model=gpt-6.3-astra;tier=ultrafast"),
        ] {
            assert_eq!(routing_hint(&[], &value, tier).unwrap(), expected);
        }
        let reviewer = [("X-Codex-Guardian".into(), "reviewer".into())];
        assert!(routing_hint(&reviewer, &value, Some("priority")).is_none());
        assert!(routing_hint(&[], &json!({}), None).is_none());
        for model in ["", "x;tier=priority", "x\r\ninjected: true"] {
            assert!(routing_hint(&[], &json!({"model":model}), None).is_none());
        }
    }

    #[test]
    fn use_only_an_installation_id_supplied_by_this_client() {
        let value = json!({"client_metadata":{"x-codex-installation-id":"from-body"}});
        let headers = [
            (INSTALLATION_ID.into(), "explicit".into()),
            (
                TURN_METADATA.into(),
                r#"{"installation_id":"from-turn"}"#.into(),
            ),
        ];
        for (input, expected) in [
            (&headers[..], "explicit"),
            (&headers[1..], "from-turn"),
            (&headers[2..], "from-body"),
        ] {
            let id = installation_id(input, &value).unwrap();
            assert_eq!(id, expected);
            assert!(id.is_sensitive());
        }
        let invalid = [(
            TURN_METADATA.into(),
            r#"{"installation_id":"a\r\nsecret:b"}"#.into(),
        )];
        assert!(installation_id(&invalid, &json!({})).is_none());
        assert!(installation_id(&[], &json!({"session_id":"do-not-use"})).is_none());
    }

    #[test]
    fn encoded_requests_are_not_compressed_twice_and_still_supply_routing_metadata() {
        let plain = br#"{"model":"live","service_tier":"priority"}"#;
        let mut gzip = flate2::read::GzEncoder::new(plain.as_slice(), flate2::Compression::fast());
        let mut gzipped = Vec::new();
        std::io::copy(&mut gzip, &mut gzipped).unwrap();
        for (encoding, bytes) in [
            (
                "zstd",
                zstd::stream::encode_all(plain.as_slice(), 0).unwrap(),
            ),
            ("gzip", gzipped),
        ] {
            let url = "https://chatgpt.com/backend-api/codex/responses/compact";
            let request = reqwest::blocking::Client::new()
                .post(url)
                .header("content-encoding", encoding);
            let upstream = OfficialHttpRequest {
                url,
                method: &Method::Post,
                body: &bytes,
                headers: &[("Content-Encoding".into(), encoding.into())],
            };
            let (Prepared::Http(request, None), tier) =
                prepare(request, &upstream, "test", None).unwrap()
            else {
                panic!("HTTP client must retain HTTP transport")
            };
            assert_eq!(tier.as_deref(), Some("priority"));
            let sent = request.build().unwrap();
            assert_eq!(sent.body().unwrap().as_bytes(), Some(bytes.as_slice()));
            assert_eq!(sent.headers().get_all("content-encoding").iter().count(), 1);
            assert_eq!(sent.headers()["content-encoding"], encoding);
            assert_eq!(sent.headers()[ROUTING_HINT], "model=live;tier=priority");
        }
    }
}

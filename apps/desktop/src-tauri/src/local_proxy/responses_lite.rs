//! Keep the Lite header and reasoning context consistent at the final transport boundary.
use std::borrow::Cow;
use std::io::Read;

use super::request_error::{Problem, RequestError, Stage};
use serde_json::{json, Value};
use tiny_http::Method;

const LITE_HEADER: &str = "x-openai-internal-codex-responses-lite";
const ALL_TURNS: &str = "all_turns";

pub(super) fn enabled(headers: &[(String, String)]) -> bool {
    headers.iter().any(|(name, value)| {
        name.eq_ignore_ascii_case(LITE_HEADER) && value.trim().eq_ignore_ascii_case("true")
    })
}

/// Also runs for resumed turns and compaction; no thread state or model-cache lookup is needed.
pub(super) fn prepare(
    method: &Method,
    url: &str,
    headers: &[(String, String)],
    body: Vec<u8>,
) -> Result<Vec<u8>, RequestError> {
    if *method != Method::Post || !super::is_responses_url(url) || !enabled(headers) {
        return Ok(body);
    }
    let encoding = super::header_value(headers, "content-encoding").unwrap_or("identity");
    let (prepared, _) = prepare_json(&body, encoding, true)?;
    Ok(match prepared {
        Cow::Borrowed(_) => body,
        Cow::Owned(repaired) => repaired,
    })
}

/// Official requests also need the final JSON for routing, usage and diagnostics before compression.
pub(super) fn prepare_json<'a>(
    body: &'a [u8],
    encoding: &str,
    lite: bool,
) -> Result<(Cow<'a, [u8]>, Value), RequestError> {
    // A non-Lite caller can send an opaque payload. Preserve its bytes and encoding
    // when we cannot inspect it, just as we do for a non-JSON body.
    let decoded = match decode(body, encoding) {
        Ok(bytes) => bytes,
        Err(_) if !lite => return Ok((Cow::Borrowed(body), Value::Null)),
        Err(error) => return Err(error),
    };
    let mut request: Value = match serde_json::from_slice(&decoded) {
        Ok(value) => value,
        Err(_) if !lite => Value::Null,
        Err(error) => return Err(RequestError::json(Stage::Lite, &error)),
    };
    if !lite {
        return Ok((Cow::Borrowed(body), request));
    }
    let object = request
        .as_object_mut()
        .ok_or(RequestError::new(Stage::Lite, Problem::ObjectRequired))?;
    let reasoning = object.entry("reasoning").or_insert_with(|| json!({}));
    if reasoning.is_null() {
        *reasoning = json!({});
    }
    let reasoning = reasoning
        .as_object_mut()
        .ok_or(RequestError::new(Stage::Lite, Problem::ReasoningObject))?;
    if reasoning.get("context").and_then(Value::as_str) == Some(ALL_TURNS) {
        return Ok((Cow::Borrowed(body), request));
    }
    reasoning.insert("context".into(), json!(ALL_TURNS));
    let encoded = serde_json::to_vec(&request)
        .map_err(|_| RequestError::new(Stage::Lite, Problem::Encode))?;
    let encoded = if is_identity(encoding) {
        encoded
    } else {
        encode(&encoded, encoding)?
    };
    super::diagnostic_event(json!({ "event": "responses_lite_context_repaired" }));
    Ok((Cow::Owned(encoded), request))
}

pub(super) fn is_identity(encoding: &str) -> bool {
    encoding.trim().is_empty() || encoding.trim().eq_ignore_ascii_case("identity")
}

pub(super) fn decode<'a>(body: &'a [u8], encoding: &str) -> Result<Cow<'a, [u8]>, RequestError> {
    // Lite compatibility must not impose a body-size limit on otherwise valid conversations.
    // Uncompressed requests are already buffered by the request worker; avoid copying them again.
    let mut reader: Box<dyn Read + '_> = match encoding.trim().to_ascii_lowercase().as_str() {
        "" | "identity" => return Ok(Cow::Borrowed(body)),
        "zstd" => Box::new(
            zstd::stream::read::Decoder::new(body)
                .map_err(|_| RequestError::new(Stage::Lite, Problem::ZstdDecode))?,
        ),
        "gzip" => Box::new(flate2::read::GzDecoder::new(body)),
        _ => return Err(RequestError::new(Stage::Lite, Problem::UnsupportedEncoding)),
    };
    let mut decoded = Vec::new();
    reader.read_to_end(&mut decoded).map_err(|_| {
        RequestError::new(
            Stage::Lite,
            if encoding.trim().eq_ignore_ascii_case("gzip") {
                Problem::GzipDecode
            } else {
                Problem::ZstdDecode
            },
        )
    })?;
    Ok(Cow::Owned(decoded))
}

pub(super) fn encode(body: &[u8], encoding: &str) -> Result<Vec<u8>, RequestError> {
    match encoding.trim().to_ascii_lowercase().as_str() {
        "" | "identity" => Ok(body.to_vec()),
        "zstd" => zstd::stream::encode_all(body, 0)
            .map_err(|_| RequestError::new(Stage::Lite, Problem::Encode)),
        "gzip" => {
            let mut encoder = flate2::read::GzEncoder::new(body, flate2::Compression::default());
            let mut encoded = Vec::new();
            encoder
                .read_to_end(&mut encoded)
                .map_err(|_| RequestError::new(Stage::Lite, Problem::Encode))?;
            Ok(encoded)
        }
        _ => Err(RequestError::new(Stage::Lite, Problem::UnsupportedEncoding)),
    }
}

/// A third-party catalog is not evidence that its gateway implements the internal Lite protocol.
/// Apply the compatibility default on every refresh; explicit local catalogs remain a CLI override.
pub(super) fn provider_catalog(
    mut payload: super::UpstreamPayload,
) -> Result<super::UpstreamPayload, String> {
    if payload.status != 200 {
        return Ok(payload);
    }
    let bytes = super::read_official_model_catalog_body(&mut payload.body)?;
    let mut catalog: Value = serde_json::from_slice(&bytes)
        .map_err(|error| RequestError::json(Stage::Catalog, &error).wire())?;
    if let Some(models) = catalog.get_mut("models").and_then(Value::as_array_mut) {
        for model in models.iter_mut().filter(|model| model.is_object()) {
            model["use_responses_lite"] = json!(false);
        }
    }
    let bytes = serde_json::to_vec(&catalog)
        .map_err(|_| RequestError::new(Stage::Catalog, Problem::Encode).wire())?;
    super::replace_model_catalog_etags(&mut payload.response_headers, &bytes);
    payload.body = super::UpstreamBody::Buffered(bytes);
    Ok(payload)
}

#[cfg(test)]
#[path = "responses_lite_tests.rs"]
mod tests;

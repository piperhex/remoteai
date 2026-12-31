//! A successful response (including an SSE error), timeout or generic failure is never replayable.
//! Only an explicit input rejection for a generated file reference can lead to one more model POST.
use super::{cache, media::Changes};
use crate::local_proxy::{
    request_error::{RequestError, Stage},
    ReqwestResponse,
};
use serde_json::Value;

const MAX_REJECTION_BYTES: usize = 64 * 1024;

#[derive(PartialEq, Eq, Debug)]
pub(super) enum Recovery {
    Original,
    Refresh,
}

pub(super) fn inspect(
    response: &mut ReqwestResponse,
    changes: &Changes,
    wire: &Value,
) -> Result<Option<Recovery>, String> {
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok());
    if !matches!(response.status().as_u16(), 400 | 404 | 422)
        || super::super::is_event_stream(content_type)
    {
        return Ok(None);
    }
    let bytes = response
        .peek_bounded(MAX_REJECTION_BYTES)
        .map_err(|error| RequestError::io(Stage::Read, &error).wire())?;
    let Some(value) = bytes.and_then(|body| serde_json::from_slice::<Value>(body).ok()) else {
        return Ok(None);
    };
    Ok(classify(&value, changes, wire))
}

fn classify(value: &Value, changes: &Changes, wire: &Value) -> Option<Recovery> {
    if super::super::indicates_model_acceptance(value) {
        return None;
    }
    let error = value["error"].as_object()?;
    let param = error
        .get("param")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let field = error
        .get("file_id")
        .and_then(Value::as_str)
        .or_else(|| rejected_field(param, wire));
    let message = error
        .get("message")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let code = value
        .pointer("/error/details/error_code")
        .and_then(Value::as_str)
        .or_else(|| error.get("code").and_then(Value::as_str))
        .unwrap_or_default();
    let named = |used: &cache::Used| {
        field.map_or_else(|| mentions_id(message, &used.id), |id| id == used.id)
    };
    let specific = changes.used.iter().any(named);
    if !specific && (field.is_some() || changes.other_files) {
        return None;
    }
    let mut refresh = rejection_kind(code, param, message, specific)? == Recovery::Refresh;
    for used in changes.used.iter().filter(|used| !specific || named(used)) {
        // Re-uploading a file that has just been rejected on its first use won't fix an incompatible API.
        refresh &= !used.fresh;
        cache::shared().forget(used);
    }
    Some(if refresh {
        Recovery::Refresh
    } else {
        Recovery::Original
    })
}

/// A parameter such as input[1].content[0].file_id disambiguates several images in one request.
fn rejected_field<'a>(param: &str, mut wire: &'a Value) -> Option<&'a str> {
    if !param.ends_with("file_id") && !param.ends_with("fileUri") {
        return None;
    }
    for part in param.split(['[', ']', '.']).filter(|part| !part.is_empty()) {
        wire = if wire.is_array() {
            wire.get(part.parse::<usize>().ok()?)?
        } else {
            wire.get(part)?
        };
    }
    wire.as_str()
}

fn mentions_id(message: &str, id: &str) -> bool {
    let identifier = |c: char| c.is_ascii_alphanumeric() || matches!(c, '-' | '_');
    message.match_indices(id).any(|(offset, _)| {
        !message[..offset].ends_with(identifier)
            && !message[offset + id.len()..].starts_with(identifier)
    })
}

const REFERENCE_NAMES: &[&str] = &[
    "file_id",
    "file id",
    "filedata",
    "file_uri",
    "fileuri",
    "file reference",
    "file source",
];

fn mentions_reference(value: &str) -> bool {
    REFERENCE_NAMES.iter().any(|field| value.contains(field))
}

/// A reference mentioned in an unrelated error (e.g. an expired key) is not a file rejection.
fn rejection_kind(code: &str, param: &str, message: &str, specific: bool) -> Option<Recovery> {
    let file_param = mentions_reference(&param.to_ascii_lowercase());
    match code {
        "file_not_found" | "file_expired" | "invalid_file_id" | "file_deleted" | "expired_file" => {
            return Some(Recovery::Refresh);
        }
        "unsupported_file_id" | "file_id_not_supported" | "unsupported_file_reference" => {
            return Some(Recovery::Original);
        }
        "unknown_parameter" | "unsupported_parameter" | "unsupported_value" if file_param => {
            return Some(Recovery::Original);
        }
        ""
        | "invalid_request"
        | "invalid_request_error"
        | "invalid_argument"
        | "invalid_parameter"
        | "unknown_parameter"
        | "unsupported_parameter"
        | "unsupported_value" => {}
        _ => return None,
    }
    let message = message.to_ascii_lowercase();
    if !file_param && !mentions_reference(&message) && !specific {
        return None;
    }
    if expired_message(&message, specific) {
        return Some(Recovery::Refresh);
    }
    let unsupported = [
        "unsupported",
        "not supported",
        "does not support",
        "unknown parameter",
        "unknown field",
        "extra inputs are not permitted",
        "unrecognized",
    ];
    let refers_to_field = file_param || (param.is_empty() && unsupported_field(&message));
    (refers_to_field && unsupported.iter().any(|term| message.contains(term)))
        .then_some(Recovery::Original)
}

fn expired_message(message: &str, specific: bool) -> bool {
    if [
        "file not found",
        "file has expired",
        "file expired",
        "no such file",
        "invalid file id",
        "invalid file_id",
        "file does not exist",
        "file_id does not exist",
        "file_id not found",
        "file_id expired",
    ]
    .iter()
    .any(|part| message.contains(part))
    {
        return true;
    }
    specific
        && message.starts_with("file")
        && ["not found", "expired", "does not exist"]
            .iter()
            .any(|end| message.trim_end_matches('.').ends_with(end))
}

fn unsupported_field(message: &str) -> bool {
    let text = message.replace(['\'', '"', '`'], "");
    if [
        "unknown parameter",
        "unknown field",
        "unrecognized field",
        "unsupported parameter",
    ]
    .iter()
    .any(|prefix| text.starts_with(prefix))
    {
        return mentions_reference(&text);
    }
    REFERENCE_NAMES.iter().any(|field| {
        text.split_once(field).is_some_and(|(before, after)| {
            before.ends_with("unsupported ")
                || before.ends_with("does not support ")
                || [
                    " is not supported",
                    " not supported",
                    " is unsupported",
                    "s are not supported",
                    "s not supported",
                ]
                .iter()
                .any(|suffix| after.starts_with(suffix))
        })
    })
}

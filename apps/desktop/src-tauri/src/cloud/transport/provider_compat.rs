//! Older servers reject unknown fields before writing any rows. Sync the other settings
//! only after that specific validation failure, keeping the local choice for the next upgrade.
use super::{CloudResponse, StatusCode, Value};

const FIELD: &str = "imageUploadEnabled";
const LEGACY_REJECTION: &str = "property imageUploadEnabled should not exist";

pub(super) fn put(
    mut body: Value,
    mut send: impl FnMut(Value) -> Result<CloudResponse, String>,
) -> Result<CloudResponse, String> {
    if !rows(&mut body).iter().any(|row| row.get(FIELD).is_some()) {
        return send(body);
    }
    let response = send(body.clone())?;
    let status = response.status();
    if status != StatusCode::BAD_REQUEST {
        return Ok(response);
    }
    let detail = response.text()?;
    if !legacy_validation_error(&detail) {
        return Err(super::super::common::format_response_error(
            "Cloud provider upload",
            status,
            &detail,
        ));
    }
    for row in rows(&mut body) {
        if let Some(fields) = row.as_object_mut() {
            fields.remove(FIELD);
        }
        if let Some(versions) = row
            .get_mut("fieldModifiedAt")
            .and_then(Value::as_object_mut)
        {
            versions.remove(FIELD);
        }
    }
    send(body)
}

fn rows(value: &mut Value) -> &mut [Value] {
    if value["providers"].is_array() {
        return value["providers"]
            .as_array_mut()
            .map(Vec::as_mut_slice)
            .unwrap_or_default();
    }
    std::slice::from_mut(value)
}

fn legacy_validation_error(detail: &str) -> bool {
    let Ok(value) = serde_json::from_str::<Value>(detail) else {
        return false;
    };
    let rejected = |value: &Value| {
        value
            .as_str()
            .is_some_and(|text| text.ends_with(LEGACY_REJECTION))
    };
    let message = &value["message"];
    rejected(message)
        || message
            .as_array()
            .is_some_and(|errors| !errors.is_empty() && errors.iter().all(rejected))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn rejection_can_identify_both_the_provider_and_field_timestamp_in_a_batch() {
        let detail = json!({"message": [
            format!("providers.0.{LEGACY_REJECTION}"),
            format!("providers.0.fieldModifiedAt.{LEGACY_REJECTION}"),
        ]});
        assert!(legacy_validation_error(&detail.to_string()));
    }

    #[test]
    fn other_errors_are_never_treated_as_a_legacy_server() {
        assert!(!legacy_validation_error(r#"{"message":"unavailable"}"#));
        assert!(!legacy_validation_error(
            &json!({"message":[LEGACY_REJECTION, "other error"]}).to_string()
        ));
        assert!(!legacy_validation_error("not JSON"));
    }
}

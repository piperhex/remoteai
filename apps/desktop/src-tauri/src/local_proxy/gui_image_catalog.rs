//! Codex writes the proxy's model list back to models_cache.json and discards extra
//! JSON fields. Keep the original modalities only for the exact ETag served to the CLI.
use super::*;
use std::path::Path;

const ORIGINAL_INPUTS: &str = "agenthub-image-modalities.json";

fn name(model: &Value) -> Option<&str> {
    model["slug"].as_str().or_else(|| model["id"].as_str())
}

fn enable_images(catalog: &mut Value) -> Value {
    let mut original = json!({});
    for model in catalog["models"].as_array_mut().into_iter().flatten() {
        let Some(slug) = name(model) else { continue };
        let inputs = &model["input_modalities"];
        if inputs
            .as_array()
            .is_some_and(|values| values.iter().any(|v| v == "image"))
        {
            continue;
        }
        original[slug] = inputs.clone();
        if let Some(inputs) = model["input_modalities"].as_array_mut() {
            inputs.push(json!("image"));
        } else {
            model["input_modalities"] = json!(["text", "image"]);
        }
    }
    original
}

// Configured providers always rebuild from their profiles. Only the official catalog
// and its fallback can become the source of a later passive CLI refresh.
pub(in crate::local_proxy) fn model_catalog<R: Runtime>(
    app: &tauri::AppHandle<R>,
    payload: UpstreamPayload,
    customize: impl FnOnce(&mut Value) -> Result<(), String>,
) -> Result<UpstreamPayload, String> {
    let mut original = Value::Null;
    let mut result = super::super::gui_context::model_catalog(payload, |catalog| {
        customize(catalog)?;
        if input_enabled(app) {
            original = enable_images(catalog);
        }
        Ok(())
    })?;
    if original
        .as_object()
        .is_none_or(|entries| entries.is_empty())
    {
        return Ok(result);
    }
    let home = crate::codex_home::gui_home(app)?;
    let headers = &mut result.response_headers;
    let source = header_value(headers, "etag").or_else(|| header_value(headers, "x-models-etag"));
    let key = short_hash_bytes(format!("{source:?}:{original}").as_bytes());
    let tag = format!("\"agenthub-input-{key}\"");
    write_json_atomic(
        &home.join(ORIGINAL_INPUTS),
        &json!({"etag":tag, "models":original}),
    )?;
    headers.retain(|(name, _)| {
        !name.eq_ignore_ascii_case("etag") && !name.eq_ignore_ascii_case("x-models-etag")
    });
    headers.push(("ETag".into(), tag));
    Ok(result)
}

pub(crate) fn restore_catalog(home: &Path, catalog: &mut Value) {
    if !catalog["etag"]
        .as_str()
        .is_some_and(|tag| tag.starts_with("\"agenthub-input-"))
    {
        return;
    }
    let Ok(saved) = crate::storage::read_json(&home.join(ORIGINAL_INPUTS)) else {
        return;
    };
    if saved["etag"] != catalog["etag"] {
        return;
    }
    for model in catalog["models"].as_array_mut().into_iter().flatten() {
        let Some(inputs) = name(model).and_then(|slug| saved["models"].get(slug)) else {
            continue;
        };
        if inputs.is_null() {
            if let Some(entry) = model.as_object_mut() {
                entry.remove("input_modalities");
            }
        } else {
            model["input_modalities"] = inputs.clone();
        }
    }
    catalog["etag"] = Value::Null;
}

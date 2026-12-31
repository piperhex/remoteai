//! Antigravity names its reasoning variants explicitly. Keep the original IDs for quota and storage.
use crate::models::{ModelReasoningEfforts, ProviderProfile, ReasoningEffort};
use serde_json::Value;
use std::collections::HashSet;

pub(crate) const IMAGE_MODELS: [&str; 2] = ["gemini-3.1-flash-image", "gemini-nano-banana-3"];

pub(crate) fn is_image_model(model: &str) -> bool {
    IMAGE_MODELS.contains(&model)
}

// https://antigravity.google/docs/cli/commands/effort/
// Match only a complete trailing level. Version numbers and fixed names such as "-thinking" are IDs.
const LEVELS: &[(&str, ReasoningEffort)] = &[
    ("low", ReasoningEffort::Low),
    ("medium", ReasoningEffort::Medium),
    ("high", ReasoningEffort::High),
    ("xhigh", ReasoningEffort::Xhigh),
    ("max", ReasoningEffort::Max),
];

fn variant(id: &str) -> Option<(&str, ReasoningEffort)> {
    let (model, level) = id.rsplit_once('-')?;
    let name = model
        .strip_prefix("gemini-")
        .or_else(|| model.strip_prefix("claude-"))?;
    if name.is_empty() || name.ends_with('-') {
        return None;
    }
    LEVELS
        .iter()
        .find(|(key, _)| *key == level)
        .map(|(_, effort)| (model, *effort))
}

/// Project each family once into both the Agent Hub and external Codex catalogs.
pub(super) fn catalog(ids: &[String]) -> (Vec<String>, ModelReasoningEfforts) {
    let mut seen = HashSet::new();
    let mut models = Vec::new();
    let mut efforts = ModelReasoningEfforts::new();
    for id in ids {
        let model = if let Some((model, level)) = variant(id) {
            efforts.entry(model.to_owned()).or_default().push(level);
            model
        } else {
            id.as_str()
        };
        if seen.insert(model) {
            models.push(model.to_owned());
        }
    }
    for levels in efforts.values_mut() {
        levels.sort_unstable();
        levels.dedup();
    }
    (models, efforts)
}

/// Resolve a named variant strictly against this login's published levels, never a guessed model.
/// The public name stays stable across turns so a slider adjustment retains conversation history.
pub(crate) fn resolve(
    provider: &ProviderProfile,
    input: &Value,
    model: String,
) -> Result<(String, Option<String>), String> {
    let requested = input["model"]
        .as_str()
        .map(str::trim)
        .filter(|id| !id.is_empty());
    if provider.model_selection_controlled_by_codex {
        if let Some((id, (base, level))) =
            requested.and_then(|id| variant(id).map(|pair| (id, pair)))
        {
            // Older clients save the full ID with a generic, sometimes conflicting, effort.
            if provider
                .model_reasoning_efforts
                .get(base)
                .is_some_and(|levels| levels.contains(&level))
            {
                return Ok((base.to_owned(), Some(id.to_owned())));
            }
            return Err("client.chat.modelUnavailableForAccount".into());
        }
    }
    let Some(levels) = provider.model_reasoning_efforts.get(&model) else {
        return Ok((model, None));
    };
    let supplied = input
        .pointer("/reasoning/effort")
        .or_else(|| input.get("reasoning_effort"));
    let default = levels
        .iter()
        .find(|&&level| level == ReasoningEffort::High)
        .or_else(|| levels.last());
    let (suffix, _) = LEVELS
        .iter()
        .find(|(name, level)| {
            levels.contains(level)
                && match supplied {
                    None | Some(Value::Null) => Some(level) == default,
                    Some(value) => value.as_str() == Some(*name),
                }
        })
        .ok_or("client.chat.effortUnavailableForAccount")?;
    let upstream = format!("{model}-{suffix}");
    Ok((model, Some(upstream)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn groups_only_published_suffixes_in_slider_order() {
        let ids = [
            "gemini-4-neon-xhigh",
            "claude-5-high-preview",
            "gemini-4-neon-low",
            "claude-opus-4-6-thinking",
            "gemini-4-neon-medium",
            "gemini-4-neon-low",
            "gemini-4-neon-high",
            "claude-opus-5-5-max",
            "external-high",
            "gemini-high",
        ];
        let (names, efforts) = catalog(&ids.map(String::from));
        assert_eq!(
            names,
            [
                "gemini-4-neon",
                "claude-5-high-preview",
                "claude-opus-4-6-thinking",
                "claude-opus-5-5",
                "external-high",
                "gemini-high"
            ]
        );
        assert_eq!(
            json!(efforts),
            json!({
                "gemini-4-neon":["low","medium","high","xhigh"], "claude-opus-5-5":["max"]
            })
        );
    }

    #[test]
    fn resolves_defaults_and_legacy_requests_without_inventing_variants() {
        let provider: ProviderProfile = serde_json::from_value(json!({
            "id":"test", "name":"Antigravity", "baseUrl":"https://example.test", "apiKey":"",
            "model":"gemini-3.6-flash", "modelSelectionControlledByCodex":true,
            "apiFormat":"geminiGenerateContent", "modelReasoningEfforts":{
                "gemini-3.6-flash":["medium","high"],"gemini-3.1-pro":["low"]
            }
        }))
        .unwrap();
        let pick = |input: Value| resolve(&provider, &input, provider.model.clone());
        assert_eq!(
            pick(json!({})).unwrap().1.as_deref(),
            Some("gemini-3.6-flash-high")
        );
        assert_eq!(
            pick(json!({"reasoning_effort":"medium"}))
                .unwrap()
                .1
                .as_deref(),
            Some("gemini-3.6-flash-medium")
        );
        assert_eq!(
            resolve(&provider, &json!({}), "gemini-3.1-pro".into())
                .unwrap()
                .1
                .as_deref(),
            Some("gemini-3.1-pro-low")
        );
        assert!(pick(json!({"reasoning":{"effort":"persistent"}})).is_err());
        assert!(pick(json!({"model":"gemini-3.1-pro-high"})).is_err());
        assert!(pick(json!({"reasoning":{"effort":"low"}})).is_err());
        assert!(pick(json!({"reasoning":{"effort":"../high"}})).is_err());
        assert_eq!(
            resolve(&provider, &json!({}), "claude-4-thinking".into())
                .unwrap()
                .1,
            None
        );
    }
}

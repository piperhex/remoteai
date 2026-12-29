use std::{path::PathBuf, time::Instant};

use lmfpd::{
    build_request, generate_challenges, Analysis, Api, DetectConfig, Detector, LoadOptions, Output,
    Sample, SampleState,
};
use serde::Serialize;
use serde_json::Value;
use tauri::{Manager, Runtime};

use crate::{
    commands::list_accounts_blocking,
    local_proxy::probe_official_fingerprint,
    models::{ProviderApiFormat, ProviderKind, ProviderProfile},
    providers::read_provider,
    storage::resolve_paths,
};

const DATA_CACHE_FILE: &str = "lmfpd/data.bin";
const SAMPLE_COUNT: usize = 3;
const REQUEST_TIMEOUT_SECONDS: f64 = 120.0;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ModelFingerprintSample {
    pub(crate) state: SampleState,
    pub(crate) count: u64,
    pub(crate) expected_count: u64,
    pub(crate) first_byte_ms: Option<u64>,
    pub(crate) response_model: Option<String>,
    pub(crate) error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ModelFingerprintCandidate {
    pub(crate) model: String,
    pub(crate) display_name: String,
    pub(crate) family: String,
    pub(crate) family_name: String,
    pub(crate) score: f64,
    pub(crate) probability: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ModelFingerprintAnalysis {
    pub(crate) decision: lmfpd::Decision,
    pub(crate) prediction: String,
    pub(crate) prediction_name: String,
    pub(crate) family_prediction: String,
    pub(crate) family_prediction_name: String,
    pub(crate) candidates: Vec<ModelFingerprintCandidate>,
    pub(crate) ranking_score: Option<f64>,
    pub(crate) probability: Option<f64>,
    pub(crate) probability_status: lmfpd::ProbabilityStatus,
    pub(crate) used_outputs: usize,
    pub(crate) evidence_label: String,
    pub(crate) evidence_reason: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ModelFingerprintReport {
    pub(crate) provider_id: String,
    pub(crate) provider_name: String,
    pub(crate) model: String,
    pub(crate) detector_built_at: String,
    pub(crate) samples: Vec<ModelFingerprintSample>,
    pub(crate) analysis: Option<ModelFingerprintAnalysis>,
    pub(crate) error: Option<String>,
}

#[tauri::command]
pub(crate) async fn detect_provider_model_fingerprint<R: Runtime + 'static>(
    app: tauri::AppHandle<R>,
    id: String,
) -> Result<ModelFingerprintReport, String> {
    tauri::async_runtime::spawn_blocking(move || {
        detect_provider_model_fingerprint_blocking(app, &id)
    })
    .await
    .map_err(|error| format!("Model fingerprint task failed: {error}"))?
}

fn detect_provider_model_fingerprint_blocking<R: Runtime>(
    app: tauri::AppHandle<R>,
    id: &str,
) -> Result<ModelFingerprintReport, String> {
    let paths = resolve_paths(&app)?;
    let provider = read_provider(&paths, id)
        .map_err(|_| "Provider configuration is unavailable".to_string())?;
    let api = detection_api(&provider)?;
    let detector = load_detector(&app)?;

    let mut config = DetectConfig::new(
        provider.base_url.clone(),
        provider.api_key.clone(),
        provider.model.clone(),
    );
    config.api = api;
    config.count = SAMPLE_COUNT;
    config.parallel = 1;
    config.strict = true;
    config.timeout = REQUEST_TIMEOUT_SECONDS;

    let result = detector
        .detect(&config)
        .map_err(|error| format!("Unable to prepare model fingerprint detection: {error}"))?;

    Ok(ModelFingerprintReport {
        provider_id: provider.id,
        provider_name: provider.name,
        model: provider.model,
        detector_built_at: detector.built_at().to_string(),
        samples: result.samples.iter().map(sample_report).collect(),
        analysis: result.analysis.as_ref().map(analysis_report),
        error: result.error,
    })
}

/// Detect one official model through a caller-selected managed account. The account id is
/// resolved from the managed account list before any network request, and every request below
/// carries that same explicit override through the isolated local-proxy credential path.
#[tauri::command]
pub(crate) async fn detect_official_account_model_fingerprint<R: Runtime + 'static>(
    app: tauri::AppHandle<R>,
    account_id: String,
    model: Option<String>,
) -> Result<ModelFingerprintReport, String> {
    tauri::async_runtime::spawn_blocking(move || {
        detect_official_account_model_fingerprint_blocking(app, &account_id, model.as_deref())
    })
    .await
    .map_err(|error| format!("Official model fingerprint task failed: {error}"))?
}

fn detect_official_account_model_fingerprint_blocking<R: Runtime>(
    app: tauri::AppHandle<R>,
    account_id: &str,
    model: Option<&str>,
) -> Result<ModelFingerprintReport, String> {
    let account = list_accounts_blocking(app.clone())?
        .into_iter()
        .find(|account| account.account_source == "codex" && account.id.as_str() == account_id)
        .ok_or_else(|| "Official account is unavailable".to_string())?;
    let model = model
        .map(str::trim)
        .filter(|model| !model.is_empty())
        .unwrap_or(crate::providers::DEFAULT_OFFICIAL_MODEL)
        .to_string();
    let detector = load_detector(&app)?;
    let config = official_probe_config(&model);
    let challenges = generate_challenges(SAMPLE_COUNT)
        .map_err(|error| format!("Unable to generate model fingerprint challenges: {error}"))?;
    let mut samples = Vec::with_capacity(challenges.len());
    let mut outputs = Vec::with_capacity(challenges.len());
    for challenge in &challenges {
        let request = build_request(&config, &challenge.prompt).map_err(|error| {
            format!("Unable to build the official fingerprint request: {error}")
        })?;
        let started = Instant::now();
        let response = probe_official_fingerprint(
            &app,
            &account.id,
            &model,
            serde_json::to_vec(&request.body).map_err(|error| {
                format!("Unable to encode the official fingerprint request: {error}")
            })?,
        );
        let sample = match response {
            Ok(response) => parse_official_probe_response(
                response.status,
                response.content_type.as_deref(),
                &response.body,
                challenge.expected_count,
                started.elapsed().as_millis() as u64,
            ),
            Err(_) => failed_official_sample(
                challenge.expected_count,
                started.elapsed().as_millis() as u64,
                "Official model request failed",
            ),
        };
        outputs.push(Output {
            text: sample.raw_text.clone(),
            expected_count: sample.expected_count,
        });
        samples.push(sample);
    }
    let valid_samples = samples
        .iter()
        .filter(|sample| matches!(sample.state, SampleState::Complete | SampleState::Truncated))
        .count();
    let analysis = (valid_samples == SAMPLE_COUNT)
        .then(|| detector.analyze(&outputs, true).ok())
        .flatten();
    let error = (valid_samples != SAMPLE_COUNT)
        .then(|| {
            format!(
                "Strict mode requires {SAMPLE_COUNT}/{SAMPLE_COUNT} successful samples; received {valid_samples}/{SAMPLE_COUNT}."
            )
        })
        .or_else(|| {
            analysis
                .as_ref()
                .filter(|analysis| analysis.used_outputs == 0)
                .map(|_| "Official fingerprint samples contained too few valid numbers".to_string())
        });
    Ok(ModelFingerprintReport {
        provider_id: account.id,
        provider_name: account.email,
        model,
        detector_built_at: detector.built_at().to_string(),
        samples: samples.iter().map(sample_report).collect(),
        analysis: analysis.as_ref().map(analysis_report),
        error,
    })
}

fn load_detector<R: Runtime>(app: &tauri::AppHandle<R>) -> Result<Detector, String> {
    let cache = fingerprint_cache_path(app)?;
    Detector::load(&LoadOptions {
        cache,
        ..LoadOptions::default()
    })
    .map_err(|error| format!("Unable to load the local model fingerprint library: {error}"))
}

fn official_probe_config(model: &str) -> DetectConfig {
    let mut config = DetectConfig::new(
        "https://chatgpt.com/backend-api/codex",
        "local-official-account",
        model,
    );
    config.api = Api::Responses;
    config.stream = true;
    config.count = SAMPLE_COUNT;
    config.parallel = 1;
    config.strict = true;
    config.timeout = REQUEST_TIMEOUT_SECONDS;
    config
}

fn parse_official_probe_response(
    status: u16,
    content_type: Option<&str>,
    body: &[u8],
    expected_count: u64,
    first_byte_ms: u64,
) -> Sample {
    if !(200..300).contains(&status) {
        return Sample {
            state: SampleState::Failed,
            text: String::new(),
            raw_text: String::new(),
            count: 0,
            expected_count,
            first_byte_ms: Some(first_byte_ms),
            response_model: None,
            response_id: None,
            error: Some(format!("Official model request returned HTTP {status}")),
        };
    }
    let text_body = String::from_utf8_lossy(body);
    let (text, response_model, response_id, completed, upstream_error) = if content_type
        .is_some_and(|value| value.to_ascii_lowercase().contains("text/event-stream"))
        || text_body
            .lines()
            .any(|line| line.trim_start().starts_with("data:"))
    {
        parse_official_sse(&text_body)
    } else {
        parse_official_json(&text_body)
    };
    let count = lmfpd::parse_numbers(&text).len() as u64;
    let error = upstream_error
        .or_else(|| {
            (!completed).then_some("Official model response ended before completion".to_string())
        })
        .or_else(|| {
            text.is_empty()
                .then_some("Official model returned no text output".to_string())
        });
    let state = if error.is_some() {
        SampleState::Failed
    } else if count > expected_count {
        SampleState::Truncated
    } else {
        SampleState::Complete
    };
    Sample {
        state,
        text: text.clone(),
        raw_text: text,
        count,
        expected_count,
        first_byte_ms: Some(first_byte_ms),
        response_model,
        response_id,
        error,
    }
}

fn failed_official_sample(expected_count: u64, first_byte_ms: u64, error: &str) -> Sample {
    Sample {
        state: SampleState::Failed,
        text: String::new(),
        raw_text: String::new(),
        count: 0,
        expected_count,
        first_byte_ms: Some(first_byte_ms),
        response_model: None,
        response_id: None,
        error: Some(error.to_string()),
    }
}

fn parse_official_sse(
    body: &str,
) -> (String, Option<String>, Option<String>, bool, Option<String>) {
    let mut text = String::new();
    let mut response_model = None;
    let mut response_id = None;
    let mut completed = false;
    let mut upstream_error = None;
    let normalized = body.replace("\r\n", "\n");
    for frame in normalized.split("\n\n") {
        let mut data = String::new();
        for line in frame.lines() {
            if let Some(value) = line.strip_prefix("data:") {
                data.push_str(value.strip_prefix(' ').unwrap_or(value));
            }
        }
        let data = data.trim();
        if data.is_empty() || data == "[DONE]" {
            completed |= data == "[DONE]";
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(data) else {
            continue;
        };
        update_response_metadata(&value, &mut response_model, &mut response_id);
        match value.get("type").and_then(Value::as_str) {
            Some("response.output_text.delta") => {
                if let Some(delta) = value.get("delta").and_then(Value::as_str) {
                    text.push_str(delta);
                }
            }
            Some("response.output_text.done") => {
                if text.is_empty() {
                    append_if_present(&mut text, value.get("text"));
                    append_if_present(&mut text, value.pointer("/part/text"));
                }
            }
            Some("response.output_item.done") => {
                if text.is_empty() {
                    text = response_output_text(value.get("item").unwrap_or(&Value::Null));
                }
            }
            Some("response.completed" | "response.done") => {
                if text.is_empty() {
                    text = response_output_text(value.get("response").unwrap_or(&value));
                }
                completed = true;
            }
            Some("error" | "response.failed" | "response.incomplete" | "response.cancelled") => {
                upstream_error = Some("Official model returned an error response".to_string());
                completed = true;
            }
            _ => {}
        }
    }
    (text, response_model, response_id, completed, upstream_error)
}

fn parse_official_json(
    body: &str,
) -> (String, Option<String>, Option<String>, bool, Option<String>) {
    let Ok(value) = serde_json::from_str::<Value>(body) else {
        return (
            String::new(),
            None,
            None,
            false,
            Some("Official model returned invalid JSON".to_string()),
        );
    };
    let mut response_model = None;
    let mut response_id = None;
    update_response_metadata(&value, &mut response_model, &mut response_id);
    let failed =
        value.get("error").is_some() || value.get("type").and_then(Value::as_str) == Some("error");
    let completed = value
        .get("status")
        .and_then(Value::as_str)
        .is_none_or(|status| status == "completed");
    (
        response_output_text(&value),
        response_model,
        response_id,
        !failed && completed,
        failed.then_some("Official model returned an error response".to_string()),
    )
}

fn update_response_metadata(value: &Value, model: &mut Option<String>, id: &mut Option<String>) {
    let response = value.get("response").unwrap_or(value);
    if model.is_none() {
        *model = response
            .get("model")
            .and_then(Value::as_str)
            .map(str::to_string);
    }
    if id.is_none() {
        *id = response
            .get("id")
            .and_then(Value::as_str)
            .map(str::to_string);
    }
}

fn response_output_text(value: &Value) -> String {
    value
        .get("output")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|item| item.get("type").and_then(Value::as_str) == Some("message"))
        .flat_map(|item| {
            item.get("content")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
        })
        .filter(|part| part.get("type").and_then(Value::as_str) == Some("output_text"))
        .filter_map(|part| part.get("text").and_then(Value::as_str))
        .collect()
}

fn append_if_present(target: &mut String, value: Option<&Value>) {
    if let Some(value) = value.and_then(Value::as_str) {
        target.push_str(value);
    }
}

fn detection_api(provider: &ProviderProfile) -> Result<Api, String> {
    if provider.kind != ProviderKind::Custom {
        return Err(
            "The first model fingerprint detector supports configured third-party Providers only"
                .to_string(),
        );
    }
    if provider.api_key.trim().is_empty() {
        return Err("Model fingerprint detection requires a Provider API key".to_string());
    }
    if provider.request_options.as_ref().is_some_and(|options| {
        options.use_full_url || !options.headers.is_empty() || !options.body.is_empty()
    }) {
        return Err(
            "Model fingerprint detection does not yet support custom Provider headers, body parameters, or full URLs"
                .to_string(),
        );
    }
    let format = provider
        .model_api_formats
        .get(&provider.model)
        .copied()
        .unwrap_or(provider.api_format);
    match format {
        ProviderApiFormat::OpenaiResponses => Ok(Api::Responses),
        ProviderApiFormat::OpenaiChat => Ok(Api::ChatCompletions),
        ProviderApiFormat::AnthropicMessages | ProviderApiFormat::GeminiGenerateContent => Err(
            "The first model fingerprint detector supports OpenAI Responses and Chat Completions Providers only"
                .to_string(),
        ),
    }
}

fn fingerprint_cache_path<R: Runtime>(app: &tauri::AppHandle<R>) -> Result<PathBuf, String> {
    let cache = app
        .path()
        .app_cache_dir()
        .map_err(|error| format!("Unable to locate the application cache directory: {error}"))?
        .join(DATA_CACHE_FILE);
    if let Some(parent) = cache.parent() {
        std::fs::create_dir_all(parent).map_err(|error| {
            format!("Unable to create the model fingerprint cache directory: {error}")
        })?;
    }
    Ok(cache)
}

fn sample_report(sample: &Sample) -> ModelFingerprintSample {
    ModelFingerprintSample {
        state: sample.state,
        count: sample.count,
        expected_count: sample.expected_count,
        first_byte_ms: sample.first_byte_ms,
        response_model: sample.response_model.clone(),
        error: sample.error.clone(),
    }
}

fn analysis_report(analysis: &Analysis) -> ModelFingerprintAnalysis {
    ModelFingerprintAnalysis {
        decision: analysis.decision,
        prediction: analysis.prediction.clone(),
        prediction_name: analysis.prediction_name.clone(),
        family_prediction: analysis.family_prediction.clone(),
        family_prediction_name: analysis.family_prediction_name.clone(),
        candidates: analysis
            .results
            .iter()
            .map(|candidate| ModelFingerprintCandidate {
                model: candidate.model.clone(),
                display_name: candidate.display_name.clone(),
                family: candidate.family.clone(),
                family_name: candidate.family_name.clone(),
                score: candidate.score,
                probability: candidate.probability,
            })
            .collect(),
        ranking_score: analysis.ranking_score,
        probability: analysis.probability,
        probability_status: analysis.probability_status,
        used_outputs: analysis.used_outputs,
        evidence_label: analysis.evidence.label.clone(),
        evidence_reason: analysis.evidence.reason.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    fn provider(format: ProviderApiFormat, api_key: &str) -> ProviderProfile {
        ProviderProfile {
            account_alias: None,
            id: "provider-1".into(),
            kind: Default::default(),
            name: "Test Provider".into(),
            group: String::new(),
            base_url: "https://provider.example/v1".into(),
            api_key: api_key.into(),
            model: "test-model".into(),
            models: vec!["test-model".into()],
            model_reasoning_efforts: BTreeMap::new(),
            model_context_windows: BTreeMap::new(),
            model_api_formats: BTreeMap::new(),
            image_input_models: Vec::new(),
            image_input_models_configured: false,
            image_upload_enabled: None,
            context_window: None,
            model_selection_controlled_by_codex: false,
            fast_mode_enabled: false,
            api_format: format,
            request_options: None,
            balance_script: None,
            market_source: None,
            balance_platform: None,
            balance_query_url: None,
            balance_query_token: None,
            wallet_query_url: None,
            wallet_query_token: None,
            wallet_username: None,
            wallet_password: None,
        }
    }

    #[test]
    fn maps_openai_provider_formats() {
        assert_eq!(
            detection_api(&provider(ProviderApiFormat::OpenaiResponses, "key")).unwrap(),
            Api::Responses
        );
        assert_eq!(
            detection_api(&provider(ProviderApiFormat::OpenaiChat, "key")).unwrap(),
            Api::ChatCompletions
        );
    }

    #[test]
    fn rejects_the_managed_openai_provider() {
        let mut configured = provider(ProviderApiFormat::OpenaiResponses, "key");
        configured.kind = ProviderKind::OpenAi;
        let error = detection_api(&configured).unwrap_err();
        assert!(error.contains("configured third-party Providers"));
    }

    #[test]
    fn rejects_unsupported_provider_formats() {
        let error =
            detection_api(&provider(ProviderApiFormat::AnthropicMessages, "key")).unwrap_err();
        assert!(error.contains("OpenAI Responses and Chat Completions"));
    }

    #[test]
    fn requires_an_api_key() {
        let error = detection_api(&provider(ProviderApiFormat::OpenaiResponses, " ")).unwrap_err();
        assert!(error.contains("API key"));
    }

    #[test]
    fn rejects_custom_provider_request_options() {
        let mut configured = provider(ProviderApiFormat::OpenaiResponses, "key");
        configured.request_options = Some(crate::models::ProviderRequestOptions {
            use_full_url: true,
            ..Default::default()
        });
        let error = detection_api(&configured).unwrap_err();
        assert!(error.contains("custom Provider headers"));
    }

    #[test]
    fn extracts_only_model_text_from_official_sse() {
        let sample = parse_official_probe_response(
            200,
            Some("text/event-stream"),
            br#"data: {"type":"response.output_text.delta","delta":"1, 2"}

data: {"type":"response.completed","response":{"model":"gpt-test","id":"resp-1"}}

"#,
            2,
            9,
        );
        assert_eq!(sample.state, SampleState::Complete);
        assert_eq!(sample.raw_text, "1, 2");
        assert_eq!(sample.count, 2);
        assert_eq!(sample.response_model.as_deref(), Some("gpt-test"));
        assert_eq!(sample.response_id.as_deref(), Some("resp-1"));
    }

    #[test]
    fn does_not_return_non_success_response_body() {
        let sample = parse_official_probe_response(401, Some("application/json"), b"secret", 2, 4);
        assert_eq!(sample.state, SampleState::Failed);
        assert_eq!(sample.raw_text, "");
        assert_eq!(
            sample.error.as_deref(),
            Some("Official model request returned HTTP 401")
        );
    }
}

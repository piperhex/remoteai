/// Older callers omit the view and still receive full bodies. Credential-bearing
/// headers are available exclusively through the single-request detail command.
#[derive(Clone, Copy, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ProxyHistoryView {
    #[default]
    Full,
    Summary,
    Request(u64),
}

#[tauri::command]
pub(crate) async fn get_proxy_session_headers<R: Runtime + 'static>(
    app: tauri::AppHandle<R>,
    session_id: String,
    request_id: u64,
) -> Result<session_http::HeaderDetails, String> {
    tauri::async_runtime::spawn_blocking(move || {
        ensure_proxy_history(&app)?;
        session_http::load(&session_id, request_id).map_err(|error| error.to_string())
    })
    .await
    .map_err(|_| "proxy.headerDetailsUnavailable".to_owned())?
}

impl ProxyHistoryView {
    fn request_id(self) -> Option<u64> {
        match self {
            Self::Request(id) => Some(id),
            _ => None,
        }
    }
}

#[tauri::command]
pub(crate) async fn list_proxy_session_requests<R: Runtime + 'static>(
    app: tauri::AppHandle<R>,
    session_id: String,
    view: Option<ProxyHistoryView>,
) -> Result<Vec<ProxySessionRequestSummary>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        ensure_proxy_history(&app)?;
        proxy_session_request_view(&session_id, view.unwrap_or_default())
    })
    .await
    .map_err(|error| format!("Proxy session request list task failed: {error}"))?
}

#[cfg(test)]
fn list_proxy_session_requests_blocking(
    session_id: &str,
) -> Result<Vec<ProxySessionRequestSummary>, String> {
    proxy_session_request_view(session_id, ProxyHistoryView::Full)
}

fn proxy_session_request_view(
    session_id: &str,
    view: ProxyHistoryView,
) -> Result<Vec<ProxySessionRequestSummary>, String> {
    check_proxy_history_save()?;
    let requests = proxy_history_requests(session_id, false, view)?;
    Ok(requests
        .into_iter()
        .map(|request| ProxySessionRequestSummary {
            id: request.id,
            started_at: request.started_at,
            status_code: request.status_code,
            status_text: request.status_code
                .and_then(|code| reqwest::StatusCode::from_u16(code).ok())
                .and_then(|status| status.canonical_reason()),
            http: request.http,
            model: request.model,
            reasoning_effort: request.reasoning_effort,
            service_tier: request.service_tier.map(|tier| tier.as_str().to_string()),
            conversation: request.conversation.map(Arc::unwrap_or_clone),
            response: request.response.map(Arc::unwrap_or_clone),
            input_attachments: request.input_attachments,
            output_attachments: request.output_attachments,
            response_truncated: request.response_truncated,
            interrupted: request.interrupted,
            first_response_time_ms: request.first_response_time_ms,
            first_token_time_ms: request.first_token_time_ms,
            response_time_ms: request.response_time_ms,
            total_tokens: request.usage.as_ref().and_then(token_usage_total),
            input_tokens: request.usage.as_ref().and_then(|usage| usage.input_tokens),
            output_tokens: request.usage.as_ref().and_then(|usage| usage.output_tokens),
            reasoning_tokens: request
                .usage
                .as_ref()
                .and_then(|usage| usage.reasoning_tokens),
            cached_tokens: request.usage.as_ref().and_then(|usage| usage.cached_tokens),
        })
        .collect())
}

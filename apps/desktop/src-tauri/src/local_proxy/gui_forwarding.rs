use super::{
    gui_auto_switch::{self, Route},
    gui_routing::{selected_target, GuiProxyRequest},
    *,
};
use std::cell::RefCell;

struct Attempt {
    route: Route,
    target: ActiveTarget,
}

pub(super) fn forward<R: Runtime>(
    request: GuiProxyRequest<'_, R>,
) -> Result<UpstreamPayload, String> {
    if matches!(
        header_value(
            request.headers,
            crate::codex_config::LOCAL_PROXY_REQUEST_PURPOSE_HEADER,
        ),
        Some(
            crate::codex_config::HELP_REQUEST_PURPOSE
                | crate::codex_config::GIT_MESSAGE_REQUEST_PURPOSE
        )
    ) {
        return forward_help(request);
    }
    if *request.method == Method::Post && is_responses_endpoint(request_path(request.url)) {
        return super::gui_images::forward(request, ImageRouteKind::Input);
    }
    forward_chat(request)
}

pub(super) fn forward_chat<R: Runtime>(
    mut request: GuiProxyRequest<'_, R>,
) -> Result<UpstreamPayload, String> {
    let route = gui_auto_switch::prepare(request.app, request.session_id)
        .map_err(|error| error.to_string())?;
    let target = selected_target(request.app, &route.selection)?;
    let attempt = RefCell::new(Attempt { route, target });
    let started_at = Instant::now();
    request.body =
        gui_system_prompts::apply(request.app, request.body).map_err(|error| error.to_string())?;
    #[derive(serde::Deserialize)]
    struct Requested {
        model: String,
    }
    let requested = serde_json::from_slice::<Requested>(&request.body).ok();
    let aggregate = matches!(attempt.borrow().target, ActiveTarget::Aggregate(_));
    let result = retry_upstream_request_for_target(
        aggregate,
        upstream_429_retry_timeout(request.app)?,
        || {
            let mut attempt = attempt.borrow_mut();
            attempt.route.begin_attempt();
            // Account selection can change after the composer validated the draft.
            // Check each attempt, including quota retries, without changing the user's route.
            context(&request, &attempt.target, started_at);
            if is_responses_endpoint(request_path(request.url))
                && requested
                    .as_ref()
                    .is_some_and(|r| stale_provider_model(&attempt.target, r.model.trim()))
            {
                // A stale selection is local and non-retryable. A transport error
                // would turn it into a 502 and replay the same conversation.
                return Ok(json_payload(
                    400,
                    json!({"error": {
                        "code": "model_unavailable_for_account",
                        "message": "账户已切换，请重新刷新模型列表。"
                    }}),
                ));
            }
            send(&request, &attempt)
        },
        |response, event| advance(&request, &attempt, response, event),
    );
    let target = attempt.into_inner().target;
    let diagnostic = proxy_diagnostic_entry(
        request.method,
        request.url,
        request.headers,
        &request.body,
        Some(&target),
        proxy_diagnostic_route(request_path(request.url), &target),
    );
    // A fallback Provider must be attributed from the final GUI target, never the shared target.
    let result =
        attach_token_usage_capture(request.app, context(&request, &target, started_at), result);
    append_proxy_diagnostic_result(request.app, diagnostic, &result, started_at.elapsed());
    result
}

fn forward_help<R: Runtime>(request: GuiProxyRequest<'_, R>) -> Result<UpstreamPayload, String> {
    use crate::codex_gui::account_selection::{self, GuiAccountSelection};
    let snapshot = account_selection::snapshot(request.app).map_err(|error| error.to_string())?;
    let expected = header_value(
        request.headers,
        crate::codex_config::HELP_ACCOUNT_REVISION_HEADER,
    )
    .and_then(|value| value.parse::<u64>().ok());
    if expected != Some(snapshot.revision) {
        return Err("Codex account changed before the help request".into());
    }
    let target = help_target(request.app, &snapshot.selection, &request.body)?;
    let account_id = match &snapshot.selection {
        GuiAccountSelection::Account(id) => Some(id.as_str()),
        _ => None,
    };
    forward_isolated(request, &target, account_id, false)
}

/// An explicit account must not join the conversation scheduler or trigger account switching.
pub(super) fn forward_isolated<R: Runtime>(
    request: GuiProxyRequest<'_, R>,
    target: &ActiveTarget,
    account_id: Option<&str>,
    image_request: bool,
) -> Result<UpstreamPayload, String> {
    let started_at = Instant::now();
    let usage = context(&request, target, started_at);
    let path = request_path(request.url);
    let diagnostic = image_request.then(|| {
        proxy_diagnostic_entry(
            request.method,
            request.url,
            request.headers,
            &request.body,
            Some(target),
            proxy_diagnostic_route(path, target),
        )
    });
    let result = forward_active_request(ActiveForwardRequest {
        app: request.app,
        method: request.method,
        url: request.url,
        headers: request.headers,
        body: request.body,
        target,
        session_id: request.session_id,
        account_id_override: account_id,
    })
    .map(|mut payload| {
        // A dedicated target is not the source of the chat model catalog.
        payload
            .response_headers
            .retain(|(name, _)| !name.eq_ignore_ascii_case("x-models-etag"));
        if let Some(account) = payload.token_usage_account.as_mut() {
            account.auto_switch_eligible = false;
            account.concurrent_request_started_at = None;
        }
        payload
    });
    let result = attach_token_usage_capture(request.app, usage, result);
    if let Some(diagnostic) = diagnostic {
        append_proxy_diagnostic_result(request.app, diagnostic, &result, started_at.elapsed());
    }
    result
}

fn help_target<R: Runtime>(
    app: &tauri::AppHandle<R>,
    selection: &crate::codex_gui::account_selection::GuiAccountSelection,
    body: &[u8],
) -> Result<ActiveTarget, String> {
    let mut target = selected_target(app, selection)?;
    let body: Value = serde_json::from_slice(body).map_err(|error| {
        request_error::RequestError::json(request_error::Stage::Request, &error).wire()
    })?;
    let model = requested_model(&body).ok_or("Missing help model")?;
    if let ActiveTarget::Provider(provider) = &mut target {
        if !providers::supports_explicit_model(provider, model) {
            return Err("The selected provider does not support the help model".into());
        }
        provider.model = model.to_owned();
    }
    if let ActiveTarget::Aggregate(aggregate) = &target {
        if aggregate.config.model != model {
            return Err("The selected aggregate does not support the help model".into());
        }
    }
    Ok(target)
}

fn context<R: Runtime>(
    request: &GuiProxyRequest<'_, R>,
    target: &ActiveTarget,
    started_at: Instant,
) -> Option<TokenUsageContext> {
    let context = token_usage_context(TokenUsageRequest {
        method: request.method,
        path: request_path(request.url),
        body: &request.body,
        headers: request.headers,
        target,
        started_at,
        session_id: request.session_id,
        session_request_id: request.session_request_id,
    });
    if let Some(context) = &context {
        update_proxy_session_target(
            request.session_id,
            request.session_request_id,
            &context.provider,
            &context.model,
        );
    }
    context
}

fn advance<R: Runtime>(
    request: &GuiProxyRequest<'_, R>,
    attempt: &RefCell<Attempt>,
    response: &UpstreamPayload,
    event: UpstreamQuotaEvent,
) -> bool {
    let UpstreamQuotaEvent::Retry {
        exhausted_account_ids,
    } = event
    else {
        return false;
    };
    let switch = if account_failure::is_authentication_failure(response) {
        gui_auto_switch::after_authentication_failure
    } else {
        gui_auto_switch::after_quota
    };
    let next = switch(
        request.app,
        &attempt.borrow().route,
        request.session_id,
        &exhausted_account_ids,
    );
    let route = match next {
        Ok(Some(route)) => route,
        Ok(None) => return false,
        Err(error) => {
            log_proxy_error!("GUI automatic account switch failed: {error}");
            return false;
        }
    };
    match selected_target(request.app, &route.selection) {
        Ok(target) => {
            attempt.replace(Attempt { route, target });
            true
        }
        Err(_) => false,
    }
}

fn send<R: Runtime>(
    request: &GuiProxyRequest<'_, R>,
    attempt: &Attempt,
) -> Result<UpstreamPayload, String> {
    let account_id = match &attempt.route.selection {
        crate::codex_gui::account_selection::GuiAccountSelection::Account(id) => Some(id.as_str()),
        _ => None,
    };
    let preview = match &attempt.target {
        ActiveTarget::Provider(p)
            if crate::antigravity_accounts::is_id(&p.id)
                && is_responses_endpoint(request_path(request.url)) =>
        {
            gemini_upstream::gui_generated_image::prepare(&request.body)
        }
        _ => None,
    };
    let (body, preview_stream) = match preview {
        Some((body, stream)) => (body, Some(stream)),
        None => (request.body.clone(), None),
    };
    let mut payload = forward_active_request(ActiveForwardRequest {
        app: request.app,
        method: request.method,
        url: request.url,
        headers: request.headers,
        body,
        target: &attempt.target,
        session_id: request.session_id,
        account_id_override: account_id,
    })?;
    if let Some(stream) = preview_stream.filter(|_| status_ok(payload.status)) {
        gemini_upstream::gui_generated_image::display(
            &mut payload,
            &crate::codex_home::gui_home(request.app)?,
            stream,
        )?;
    }
    // The generic retry loop also serves the main proxy; GUI exclusions remain private.
    if let Some(account) = payload.token_usage_account.as_mut() {
        account.auto_switch_eligible = false;
        account.concurrent_request_started_at = None;
    }
    if let ActiveTarget::Provider(provider) = &attempt.target {
        if !providers::uses_upstream_official_models(provider) {
            payload
                .response_headers
                .retain(|(name, _)| !name.eq_ignore_ascii_case("x-models-etag"));
            payload.response_headers.push((
                "x-models-etag".into(),
                provider_models_etag_with_image_route(
                    provider,
                    super::gui_images::input_enabled(request.app),
                ),
            ));
        }
    }
    Ok(payload)
}

fn stale_provider_model(target: &ActiveTarget, model: &str) -> bool {
    if let ActiveTarget::Provider(p) = target {
        if crate::antigravity_accounts::is_id(&p.id) {
            // Background turns can retain their GPT model after an account
            // switch. Never substitute the managed login's default for them.
            return model.starts_with("gpt-") && !p.models.iter().any(|id| id == model);
        }
    }
    if !model.starts_with("gemini-") && !model.starts_with("claude-") {
        return false;
    }
    match target {
        ActiveTarget::Official { .. } => true,
        // Check the requested ID before selected_provider_model silently
        // substitutes the new provider's default. Keep legacy effort IDs on managed logins.
        ActiveTarget::Provider(p) => {
            providers::uses_upstream_official_models(p)
                || (p.model_selection_controlled_by_codex
                    && !providers::supports_explicit_model(p, model))
        }
        _ => false,
    }
}

#[cfg(test)]
#[path = "gui_model_guard_tests.rs"]
mod model_guard_tests;

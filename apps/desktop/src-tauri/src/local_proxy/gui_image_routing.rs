//! Use the image target for this request only. Never enter chat failover on a pinned route.
use super::*;
use crate::local_proxy::{gui_forwarding, gui_routing::GuiProxyRequest};

/// Prefer this account's advertised vision models when available. A restart clears discovery
/// data, so an explicit saved name must also work before the next manual catalog refresh.
fn input_model<R: Runtime>(
    app: &tauri::AppHandle<R>,
    id: &str,
    selected: Option<&str>,
) -> Result<String, SettingsError> {
    let state = app.try_state::<GuiState>();
    let cache = state
        .as_ref()
        .map(|state| state.proxy.image_input_models.lock())
        .transpose()
        .map_err(|_| SettingsError::Models)?;
    let models = cache.as_ref().and_then(|entries| entries.get(id));
    if let Some(name) = selected {
        if models.is_some_and(|list| !list.iter().any(|model| model == name)) {
            return Err(SettingsError::InputUnavailable);
        }
        return Ok(name.to_owned());
    }
    let default = providers::official_model();
    Ok(models
        .filter(|list| !list.contains(&default))
        .and_then(|list| list.first())
        .cloned()
        .unwrap_or(default))
}

pub(super) fn resolve<R: Runtime>(
    app: &tauri::AppHandle<R>,
    selection: &ImageSelection,
    route: ImageRouteKind,
) -> Result<Option<ActiveTarget>, SettingsError> {
    validate_shape(selection, route)?;
    let paths = || resolve_paths(app).map_err(|_| SettingsError::Load);
    let target = match selection {
        ImageSelection::Chat => return Ok(None),
        ImageSelection::Account { id } | ImageSelection::OfficialModel { id, .. } => {
            validate_account(&paths()?, id, route)?;
            let model = match selection {
                ImageSelection::OfficialModel { model, .. } => input_model(app, id, Some(model))?,
                _ if route == ImageRouteKind::Input => input_model(app, id, None)?,
                _ => providers::official_model(),
            };
            ActiveTarget::Official { model }
        }
        ImageSelection::Provider { id, model } => {
            let mut provider =
                providers::read_provider(&paths()?, id).map_err(|_| unavailable(route))?;
            providers::ensure_not_local_proxy_base_url(&provider.base_url)
                .map_err(|_| unavailable(route))?;
            if provider.id != *id || !available_models(&provider, route).any(|name| name == model) {
                return Err(unavailable(route));
            }
            provider.model.clone_from(model);
            provider.model_selection_controlled_by_codex = false;
            ActiveTarget::Provider(Box::new(provider))
        }
    };
    Ok(Some(target))
}

pub(crate) fn input_enabled<R: Runtime>(app: &tauri::AppHandle<R>) -> bool {
    matches!(load(app, ImageRouteKind::Input), Ok(selection) if selection != ImageSelection::Chat)
}

/// Do not mistake a file, an audio attachment or a literal mention of input_image for an image.
fn has_image(request: &Value) -> bool {
    let Some(input) = request.get("input") else {
        return false;
    };
    contains_input_image(input)
        || input.as_array().is_some_and(|items| {
            items.iter().any(|item| {
                matches!(
                    item["type"].as_str(),
                    Some("function_call_output" | "custom_tool_call_output")
                ) && item.get("output").is_some_and(contains_input_image)
            })
        })
}

enum InputRoute {
    Chat,
    Vision,
    Stale,
}

/// Check the draft before replacing the model with a pinned vision model.
/// Never enter the chat scheduler just to validate an image request.
fn input_route<R: Runtime>(request: &GuiProxyRequest<'_, R>) -> Result<InputRoute, String> {
    use crate::codex_gui::account_selection::{self, GuiAccountSelection};
    let Ok(body) = serde_json::from_slice::<Value>(&request.body) else {
        return Ok(InputRoute::Chat);
    };
    if !has_image(&body) {
        return Ok(InputRoute::Chat);
    }
    let Some(model) = body["model"].as_str().map(str::trim) else {
        return Ok(InputRoute::Vision);
    };
    let app = request.app;
    let chat = account_selection::snapshot(app).map_err(|error| error.to_string())?;
    let previous = account_selection::previous_managed_model(app, chat.revision, || Some(model));
    match &chat.selection {
        GuiAccountSelection::Account(_) => {}
        GuiAccountSelection::Provider(id) if crate::antigravity_accounts::is_id(id) => {
            // A reference image belongs to the explicit generation prompt.
            if gemini_upstream::is_image_model(model) {
                return Ok(InputRoute::Chat);
            }
            if !model.starts_with("gpt-") {
                return Ok(InputRoute::Vision);
            }
        }
        // Independent vision routing does not require loading a third-party
        // chat profile unless this draft came from the previous managed login.
        _ if previous.is_none() => return Ok(InputRoute::Vision),
        _ => {}
    }
    let target = gui_routing::selected_target(app, &chat.selection)?;
    if gui_forwarding::stale_selection(&target, || Some(model), || previous) {
        return Ok(InputRoute::Stale);
    }
    Ok(InputRoute::Vision)
}

fn select_image_model(
    body: Vec<u8>,
    headers: &[(String, String)],
    model: &str,
) -> Result<Vec<u8>, String> {
    let content_type = header_value(headers, "content-type");
    if content_type.is_some_and(|value| value.starts_with("multipart/form-data")) {
        let body = body_with_selected_image_model(body, model, content_type);
        if multipart_request_text_field(&body, headers, "model").as_deref() == Some(model) {
            return Ok(body);
        }
    } else if let Ok(Value::Object(mut object)) = serde_json::from_slice(&body) {
        object.insert("model".into(), json!(model));
        return serde_json::to_vec(&object)
            .map_err(|_| "client.imageGeneration.invalid".to_owned());
    }
    Err("client.imageGeneration.invalid".into())
}

fn pinned<R: Runtime>(
    mut request: GuiProxyRequest<'_, R>,
    selection: &ImageSelection,
    route: ImageRouteKind,
    target: &ActiveTarget,
) -> Result<UpstreamPayload, String> {
    let account = match selection {
        ImageSelection::Account { id } | ImageSelection::OfficialModel { id, .. } => {
            Some(id.as_str())
        }
        _ => None,
    };
    if route == ImageRouteKind::Input {
        let model = match target {
            ActiveTarget::Official { model } => model,
            ActiveTarget::Provider(provider) => &provider.model,
            _ => return Err(SettingsError::InputUnavailable.to_string()),
        };
        request.body = gui_system_prompts::snapshot(request.app)
            .map_err(|error| error.to_string())?
            .apply(request.body, target);
        request.body = body_with_selected_model(request.body, model);
    } else if let ActiveTarget::Provider(provider) = target {
        request.body = select_image_model(request.body, request.headers, &provider.model)?;
    }
    gui_forwarding::forward_isolated(request, target, account, true)
}

fn dispatch<R: Runtime>(
    request: GuiProxyRequest<'_, R>,
    route: ImageRouteKind,
) -> Result<UpstreamPayload, String> {
    let selection = load(request.app, route);
    if route == ImageRouteKind::Input && !matches!(selection, Ok(ImageSelection::Chat)) {
        match input_route(&request)? {
            InputRoute::Chat => return gui_forwarding::forward_chat(request),
            InputRoute::Stale => return Ok(gui_forwarding::unavailable_model()),
            InputRoute::Vision => {}
        }
    }
    let result = selection.and_then(|selection| {
        resolve(request.app, &selection, route).map(|target| (selection, target))
    });
    match result {
        Ok((_, None)) => gui_forwarding::forward_chat(request),
        Ok((selection, Some(target))) => pinned(request, &selection, route, &target),
        // Return a non-retryable response. The UI translates this code at the display boundary.
        Err(_) if route == ImageRouteKind::Input => Ok(json_payload(
            400,
            json!({
                "error":{"message": "client.imageGeneration.inputUnavailable"}
            }),
        )),
        Err(error) => Err(error.to_string()),
    }
}

pub(in crate::local_proxy) fn forward<R: Runtime>(
    request: GuiProxyRequest<'_, R>,
    route: ImageRouteKind,
) -> Result<UpstreamPayload, String> {
    if route == ImageRouteKind::Input {
        return dispatch(request, route);
    }
    let app = request.app;
    let turn_id = header_value(request.headers, "x-codex-image-turn-id");
    let result = dispatch(request, route);
    super::super::gui_image_errors::record(app, turn_id, &result);
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_image_parts_in_tool_output_but_never_plain_text_or_other_media() {
        for part in ["input_file", "input_audio", "output_text", "input_image"] {
            let body = json!({"input":[{"type":"function_call_output", "output":[
                {"type":part, "text":"input_image"}
            ]}]});
            assert_eq!(has_image(&body), part == "input_image");
        }
        assert!(!has_image(
            &json!({"input":"input_image","tools":[{"type":"input_image"}]})
        ));
    }

    #[test]
    fn multipart_edits_replace_or_add_the_selected_model_and_preserve_binary_image_bytes() {
        let headers = vec![(
            "content-type".into(),
            "multipart/form-data; boundary=test".into(),
        )];
        let file = b"--test\r\nContent-Disposition: form-data; name=\"image\"; \
            filename=\"art.png\"\r\n\r\n\xff\x00\xaa\r\n";
        let field =
            b"--test\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\ngpt-image-2\r\n";
        for existing in [&field[..], &[]] {
            let body = [file.as_slice(), existing, b"--test--\r\n"].concat();
            let encoded = select_image_model(body, &headers, "studio-image").unwrap();
            assert!(encoded.starts_with(file));
            assert!(encoded.ends_with(b"--test--\r\n"));
            assert_eq!(
                multipart_request_text_field(&encoded, &headers, "model").as_deref(),
                Some("studio-image")
            );
        }
        assert!(select_image_model(file.to_vec(), &headers, "studio-image").is_err());
        assert!(select_image_model(Vec::new(), &[], "studio-image").is_err());
    }
}

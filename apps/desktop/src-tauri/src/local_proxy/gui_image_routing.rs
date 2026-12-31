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
fn has_image(body: &[u8]) -> bool {
    let Ok(request) = serde_json::from_slice::<Value>(body) else {
        return false;
    };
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

/// A reference image is part of the explicit generation prompt. Do not
/// redirect it, or its conversation history, to a separate vision account.
fn managed_generation<R: Runtime>(request: &GuiProxyRequest<'_, R>) -> bool {
    use crate::codex_gui::account_selection::{self, GuiAccountSelection};
    if !gui_forwarding::requested_gui_model(&request.body)
        .is_some_and(|name| gemini_upstream::is_image_model(name.trim()))
    {
        return false;
    }
    matches!(account_selection::read(request.app), Ok(GuiAccountSelection::Provider(id))
        if crate::antigravity_accounts::is_id(&id))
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
    if route == ImageRouteKind::Input
        && (matches!(selection, Ok(ImageSelection::Chat))
            || !has_image(&request.body)
            || managed_generation(&request))
    {
        return gui_forwarding::forward_chat(request);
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
            assert_eq!(
                has_image(&serde_json::to_vec(&body).unwrap()),
                part == "input_image"
            );
        }
        assert!(!has_image(
            br#"{"input":"input_image","tools":[{"type":"input_image"}]}"#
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

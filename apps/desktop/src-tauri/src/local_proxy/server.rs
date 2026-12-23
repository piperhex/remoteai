fn set_local_proxy_enabled(paths: &Paths, enabled: bool) -> Result<(), String> {
    let mut state = read_state(paths);
    state.local_proxy_enabled = enabled;
    write_state(paths, &state)
}

/// Wire values shared by external proxy settings and upstream request bodies.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ProxyServiceTier {
    #[default]
    Default,
    Priority,
    Ultrafast,
}

impl ProxyServiceTier {
    fn as_str(self) -> &'static str {
        match self {
            Self::Default => "default",
            Self::Priority => "priority",
            Self::Ultrafast => "ultrafast",
        }
    }
}

static PROXY_SERVICE_TIER: OnceLock<RwLock<ProxyServiceTier>> = OnceLock::new();

fn proxy_service_tier() -> ProxyServiceTier {
    PROXY_SERVICE_TIER
        .get_or_init(|| RwLock::new(ProxyServiceTier::default()))
        .read()
        .map(|tier| *tier)
        .unwrap_or_default()
}

pub(crate) fn proxy_service_tier_name() -> &'static str {
    proxy_service_tier().as_str()
}

fn set_proxy_service_tier(tier: ProxyServiceTier) {
    if let Ok(mut current) = PROXY_SERVICE_TIER
        .get_or_init(|| RwLock::new(ProxyServiceTier::default()))
        .write()
    {
        *current = tier;
    }
}

#[cfg(test)]
fn parse_proxy_service_tier(value: &Value) -> Result<ProxyServiceTier, &'static str> {
    parse_proxy_service_tier_name(value.get("service_tier").and_then(Value::as_str))
}

fn parse_proxy_service_tier_name(value: Option<&str>) -> Result<ProxyServiceTier, &'static str> {
    match value {
        Some("default") => Ok(ProxyServiceTier::Default),
        Some("priority" | "fast") => Ok(ProxyServiceTier::Priority),
        Some("ultrafast") => Ok(ProxyServiceTier::Ultrafast),
        _ => Err("service_tier must be default, priority, fast or ultrafast"),
    }
}

fn effective_proxy_service_tier(
    body: &[u8],
    override_tier: Option<ProxyServiceTier>,
) -> Option<ProxyServiceTier> {
    if override_tier.is_some() {
        return override_tier;
    }
    let Ok(value) = serde_json::from_slice::<Value>(body) else {
        return None;
    };
    match value.get("service_tier").and_then(Value::as_str) {
        None => Some(ProxyServiceTier::Default),
        value => parse_proxy_service_tier_name(value).ok(),
    }
}

pub(crate) fn set_proxy_service_tier_by_name(value: &str) -> bool {
    let Ok(tier) = parse_proxy_service_tier_name(Some(value)) else {
        return false;
    };
    set_proxy_service_tier(tier);
    true
}

fn update_proxy_service_tier_for_openai_auth(account_id: Option<&str>) -> bool {
    if account_id.is_none() || proxy_service_tier() == ProxyServiceTier::Default {
        return false;
    }
    set_proxy_service_tier(ProxyServiceTier::Default);
    true
}

fn start_server<R: Runtime>(app: tauri::AppHandle<R>) -> Result<bool, String> {
    let mut guard = runtime()
        .lock()
        .map_err(|_| "Local proxy runtime lock is poisoned".to_string())?;
    if guard.is_some() {
        return Ok(false);
    }
    set_proxy_service_tier(ProxyServiceTier::default());

    let state = read_state(&resolve_paths(&app)?);
    set_system_prompt_filter_runtime_config(
        state.system_prompt_filter_enabled,
        state.system_prompt_filter_rules.clone(),
    );
    set_system_prompt_injection_runtime_config(
        state.system_prompt_injection_enabled,
        state.system_prompt_injection_prompts.clone(),
    );
    let bind_addr = format!(
        "{}:{LOCAL_PROXY_PORT}",
        proxy_bind_host(lan_listening_enabled(&state))
    );
    let server = Arc::new(bind_http_server(&bind_addr)?);
    let server_for_thread = server.clone();
    let handle = thread::Builder::new()
        .name("codex-switch-local-proxy".to_string())
        .spawn(move || {
            for request in server_for_thread.incoming_requests() {
                let request_app = app.clone();
                let listener = Arc::downgrade(&server_for_thread);
                let _ = thread::Builder::new()
                    .name("codex-switch-local-proxy-request".to_string())
                    .spawn(move || serve_request(request_app, request, RequestOrigin::External, listener));
            }
        })
        .map_err(|error| format!("Failed to spawn local proxy thread: {error}"))?;
    *guard = Some(ProxyRuntime {
        server,
        handle: Some(handle),
    });
    Ok(true)
}

fn proxy_bind_host(listen_on_all_interfaces: bool) -> &'static str {
    if listen_on_all_interfaces {
        LOCAL_PROXY_LAN_HOST
    } else {
        LOCAL_PROXY_HOST
    }
}

fn configured_lan_api_key(state: &ManagerStateFile) -> Option<&str> {
    state
        .local_proxy_lan_api_keys
        .iter()
        .find(|key| key.enabled && !key.api_key.trim().is_empty())
        .map(|key| key.api_key.as_str())
        .or_else(|| {
            state
                .local_proxy_lan_api_key
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
        })
}

fn lan_listening_enabled(state: &ManagerStateFile) -> bool {
    state.local_proxy_listen_on_all_interfaces && configured_lan_api_key(state).is_some()
}

fn bind_http_server(bind_addr: &str) -> Result<Server, String> {
    let deadline = Instant::now() + LOCAL_PROXY_REBIND_RETRY_TIMEOUT;
    loop {
        match Server::http(bind_addr) {
            Ok(server) => return Ok(server),
            Err(error) => {
                let address_in_use = is_address_in_use(error.as_ref());
                if !address_in_use || Instant::now() >= deadline {
                    return Err(format!(
                        "Failed to start local proxy at {bind_addr}: {error}"
                    ));
                }
                thread::sleep(LOCAL_PROXY_REBIND_RETRY_INTERVAL);
            }
        }
    }
}

fn is_address_in_use(error: &(dyn std::error::Error + 'static)) -> bool {
    let mut current = Some(error);
    while let Some(error) = current {
        if error
            .downcast_ref::<io::Error>()
            .is_some_and(|error| error.kind() == io::ErrorKind::AddrInUse)
        {
            return true;
        }
        current = error.source();
    }
    false
}

fn listener_wake_address(server: &Server) -> Option<SocketAddr> {
    server.server_addr().to_ip().map(|address| {
        let ip = match address.ip() {
            IpAddr::V4(ip) if ip.is_unspecified() => IpAddr::V4(Ipv4Addr::LOCALHOST),
            IpAddr::V6(ip) if ip.is_unspecified() => IpAddr::V6(Ipv6Addr::LOCALHOST),
            ip => ip,
        };
        SocketAddr::new(ip, address.port())
    })
}

fn stop_proxy_runtime(mut proxy_runtime: ProxyRuntime) {
    proxy_runtime.server.unblock();
    if let Some(handle) = proxy_runtime.handle.take() {
        let _ = handle.join();
    }

    // tiny_http owns the listening socket in an internal accept thread. Its
    // Server::drop wake-up connects to the bound address, which does not
    // reliably wake a 0.0.0.0 listener on Windows. Arrange an explicit
    // loopback connection after drop sets the close flag, then wait for it.
    let wake = listener_wake_address(&proxy_runtime.server).and_then(|address| {
        let (sender, receiver) = std::sync::mpsc::channel();
        thread::Builder::new()
            .name("codex-switch-local-proxy-shutdown".to_string())
            .spawn(move || {
                if receiver.recv().is_ok() {
                    if let Ok(stream) =
                        TcpStream::connect_timeout(&address, Duration::from_millis(100))
                    {
                        let _ = stream.shutdown(Shutdown::Both);
                    }
                }
            })
            .ok()
            .map(|handle| (sender, handle))
    });
    drop(proxy_runtime.server);
    if let Some((sender, handle)) = wake {
        let _ = sender.send(());
        let _ = handle.join();
    }
}

fn stop_server() {
    let runtime = runtime().lock().ok().and_then(|mut guard| guard.take());
    if let Some(proxy_runtime) = runtime {
        stop_proxy_runtime(proxy_runtime);
    }
    clear_proxy_session_routing();
    aggregate_scheduler::clear();
}

#[derive(Clone, Copy)]
enum RequestOrigin {
    External,
    Gui,
}

#[cfg(test)]
fn handle_request<R: Runtime>(app: tauri::AppHandle<R>, request: Request) {
    let listener = runtime().lock().ok()
        .and_then(|guard| guard.as_ref().map(|current| Arc::downgrade(&current.server)))
        .unwrap_or_default();
    serve_request(app, request, RequestOrigin::External, listener);
}

fn serve_request<R: Runtime>(
    app: tauri::AppHandle<R>,
    mut request: Request,
    origin: RequestOrigin,
    listener: std::sync::Weak<Server>,
) {
    let _diagnostic_scope = match diagnostic_log_path(&app) {
        Ok(path) => Some(DiagnosticScope::enter(path)),
        Err(_) => {
            eprintln!("Could not initialize proxy request diagnostics");
            None
        }
    };
    diagnostic_event(json!({
        "event": "request_started", "method": request.method().as_str(),
        "path": request_path(request.url())
    }));
    let call = ProxyCall::new(&app, &request, origin);
    let upgrade = responses_ws::requested(&call.headers);
    let key = match call.authorize(upgrade) {
        Ok(id) => id,
        Err(payload) => return respond_payload(request, *payload),
    };
    if upgrade {
        return responses_ws::serve(request, call, key, listener);
    }
    let _lan_key_scope = lan_keys::RequestKeyScope::enter(key);
    let mut body = Vec::new();
    if let Err(error) = request.as_reader().read_to_end(&mut body) {
        respond_error(
            request,
            400,
            request_error::RequestError::io(request_error::Stage::Request, &error).to_string(),
        );
        return;
    }

    call.dispatch(body, |payload, session| respond_session_payload(request, payload, session));
}

fn request_origin_allowed(
    origin: RequestOrigin, url: &str, headers: &[(String, String)], is_loopback: bool,
) -> bool {
    let gui_path = gui_routing::upstream_path(url).is_some();
    match origin {
        RequestOrigin::External => !gui_path,
        RequestOrigin::Gui => gui_path && is_loopback
            && request_has_valid_api_key(headers, crate::codex_config::LOCAL_PROXY_TOKEN),
    }
}

fn upstream_error_message(error: &str) -> String {
    error_messages::gui(error)
}

fn request_has_valid_api_key(headers: &[(String, String)], expected: &str) -> bool {
    let header_key_matches = ["x-api-key", "openai-api-key", "api-key"]
        .into_iter()
        .filter_map(|name| header_value(headers, name).map(str::trim))
        .any(|actual| !actual.is_empty() && api_keys_equal(expected, actual));
    let bearer_key_matches = header_value(headers, "authorization")
        .map(str::trim)
        .and_then(|value| {
            value
                .get(..7)
                .filter(|prefix| prefix.eq_ignore_ascii_case("bearer "))
                .map(|_| value[7..].trim())
        })
        .filter(|value| !value.is_empty())
        .is_some_and(|actual| api_keys_equal(expected, actual));
    header_key_matches || bearer_key_matches
}

fn api_keys_equal(expected: &str, actual: &str) -> bool {
    let expected = expected.as_bytes();
    let actual = actual.as_bytes();
    expected.len() == actual.len()
        && expected
            .iter()
            .zip(actual)
            .fold(0_u8, |difference, (left, right)| {
                difference | (left ^ right)
            })
            == 0
}

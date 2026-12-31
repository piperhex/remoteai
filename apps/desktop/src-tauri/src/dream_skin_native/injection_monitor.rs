fn runtime_proxy_running() -> bool {
    crate::local_proxy::is_running()
}

fn runtime_enhancements_enabled() -> bool {
    crate::client_integration::enabled_for(runtime_proxy_running())
}

fn ensure_skin_allowed() -> Result<(), String> {
    if runtime_enhancements_enabled() {
        return Ok(());
    }
    Err("请先在设置中开启「ChatGPT 增强功能」，再使用皮肤。".to_string())
}

fn is_skin_surface_url(value: &str) -> bool {
    let Ok(url) = Url::parse(value) else {
        return false;
    };
    let is_avatar_route =
        |route: &str| route == "/avatar-overlay" || route.starts_with("/avatar-overlay/");
    url.scheme() == "app"
        && !url
            .path()
            .ends_with("/avatar-overlay-composition-surface.html")
        && !is_avatar_route(url.path())
        && !url
            .query_pairs()
            .any(|(key, route)| key == "initialRoute" && is_avatar_route(&route))
}

fn inject_target(
    target: &CdpTarget,
    port: u16,
    payload: &LoadedPayload,
    previous_script: Option<&str>,
) -> Result<Option<InjectedTarget>, String> {
    let mut session = CdpSession::connect(target, port)?;
    session.enable()?;
    if let Some(identifier) = previous_script {
        session.remove_early(identifier);
    }
    let early = early_payload(payload);
    let early_script_id = session.register_early(&early)?;
    let result = apply_skin_in_session(&mut session, payload, &early);

    match result {
        Ok(true) => Ok(Some(InjectedTarget {
            revision: payload.revision.clone(),
            early_script_id,
        })),
        Ok(false) => {
            if let Some(identifier) = early_script_id.as_deref() {
                session.remove_early(identifier);
            }
            // A published CDP page can precede the React shell by several seconds.
            // Leave it pending so the monitor retries when the shell is ready.
            Ok(None)
        }
        Err(error) => {
            if let Some(identifier) = early_script_id.as_deref() {
                session.remove_early(identifier);
            }
            Err(error)
        }
    }
}

fn apply_skin_in_session(
    session: &mut CdpSession,
    payload: &LoadedPayload,
    early: &str,
) -> Result<bool, String> {
    const SHELL_PROBE_TIMEOUT: Duration = Duration::from_millis(1800);
    session.evaluate(early)?;
    if !wait_for_codex_probe(session, SHELL_PROBE_TIMEOUT)? {
        return Ok(false);
    }
    let revision_json =
        serde_json::to_string(&payload.revision).map_err(|error| error.to_string())?;
    let early_applied = session.evaluate(&format!(
        "window.__CODEX_DREAM_SKIN_EARLY_APPLIED__ === {revision_json}"
    ))?;
    if early_applied.as_bool() != Some(true) {
        let fallback_generation = serde_json::to_string(&format!("fallback:{}", payload.revision))
            .map_err(|error| error.to_string())?;
        session.evaluate(&format!(
            "window.__CODEX_DREAM_SKIN_EARLY_GENERATION__ = {fallback_generation}"
        ))?;
        session.evaluate(&payload.source)?;
        session.evaluate(&format!(
            "window.__CODEX_DREAM_SKIN_EARLY_APPLIED__ = {revision_json}"
        ))?;
    }
    let verification = session.evaluate(VERIFY_PAYLOAD)?;
    if verification.get("pass").and_then(Value::as_bool) != Some(true) {
        return Err(format!(
            "Dream Skin target verification failed: {verification}"
        ));
    }
    Ok(true)
}

#[derive(Debug, PartialEq, Eq)]
enum SkinRefresh {
    Ready,
    Pending,
}

fn refresh_skin_target(
    target: &CdpTarget,
    port: u16,
    payload: &LoadedPayload,
    injected: &mut HashMap<String, InjectedTarget>,
) -> Result<SkinRefresh, String> {
    if !is_skin_surface_url(&target.url) {
        return Ok(SkinRefresh::Ready);
    }
    let current = injected.get(&target.id);
    if current.is_some_and(|entry| entry.revision == payload.revision) {
        return Ok(SkinRefresh::Ready);
    }
    let previous_script = current.and_then(|entry| entry.early_script_id.as_deref());
    if let Some(next) = inject_target(target, port, payload, previous_script)? {
        injected.insert(target.id.clone(), next);
        Ok(SkinRefresh::Ready)
    } else {
        injected.remove(&target.id);
        Ok(SkinRefresh::Pending)
    }
}

fn remove_target(
    target: &CdpTarget,
    port: u16,
    previous_script: Option<&str>,
) -> Result<(), String> {
    let mut session = CdpSession::connect(target, port)?;
    session.enable()?;
    if let Some(identifier) = previous_script {
        session.remove_early(identifier);
    }
    session.evaluate(REMOVE_PAYLOAD)?;
    Ok(())
}

const MONITOR_IDLE_INTERVAL: Duration = Duration::from_secs(30);
const MONITOR_START_INTERVAL: Duration = Duration::from_millis(400);
const MONITOR_FIRST_RETRY: Duration = Duration::from_secs(1);
const MONITOR_MAX_RETRY: Duration = Duration::from_secs(8);

#[derive(Default)]
struct RendererMonitorState {
    injected: HashMap<String, InjectedTarget>,
    last_port: Option<u16>,
    launch_id: String,
    recovery: RendererRecovery,
    last_sync_check: Option<Instant>,
    retry_delay: Duration,
}

impl RendererMonitorState {
    fn poll(
        &mut self,
        paths: &RuntimePaths,
        state: Option<&NativeSessionState>,
        woken: bool,
    ) -> Duration {
        if woken {
            self.retry_delay = Duration::ZERO;
        }
        let launching = RUNTIME_LAUNCHING.load(Ordering::Acquire);
        let Some(state) = state else {
            // An unreadable snapshot neither ends the session nor authorizes probing the old port.
            self.recovery.reset();
            return self.retry(launching);
        };
        let Some(port) = state.port else {
            *self = Self::default();
            return MONITOR_IDLE_INTERVAL;
        };
        if self.last_port != state.port || self.launch_id != state.launch_id {
            *self = Self {
                last_port: state.port,
                launch_id: state.launch_id.clone(),
                ..Self::default()
            };
        }
        let starting = launching || state.session == NativeRuntimeStatus::Starting;
        let result = self.refresh(paths, state, port);
        self.next_delay(result, starting)
    }

    fn retry(&mut self, starting: bool) -> Duration {
        let limit = if starting {
            MONITOR_FIRST_RETRY * 2
        } else {
            MONITOR_MAX_RETRY
        };
        self.retry_delay = (self.retry_delay * 2).clamp(MONITOR_FIRST_RETRY, limit);
        self.retry_delay
    }

    fn next_delay(&mut self, result: Result<SkinRefresh, String>, starting: bool) -> Duration {
        match result {
            Ok(status) => {
                self.retry_delay = Duration::ZERO;
                if starting || status == SkinRefresh::Pending {
                    MONITOR_START_INTERVAL
                } else {
                    RENDERER_SYNC_INTERVAL
                }
            }
            Err(error) => {
                if !error.contains("CDP is unavailable") {
                    eprintln!("Codex renderer monitor: {error}");
                }
                self.retry(starting)
            }
        }
    }

    fn refresh(
        &mut self,
        paths: &RuntimePaths,
        state: &NativeSessionState,
        port: u16,
    ) -> Result<SkinRefresh, String> {
        let targets = match list_targets(port) {
            Err(error) if error.contains("CDP is unavailable") => {
                recover_after_outage(paths, state, &mut self.recovery)?;
                return Err(error);
            }
            result => {
                self.recovery.reset();
                result?
            }
        };
        maintain_renderer_sync(&targets, port, &mut self.last_sync_check);
        self.injected
            .retain(|id, _| targets.iter().any(|target| &target.id == id));
        if targets.is_empty() {
            return Ok(SkinRefresh::Ready);
        }
        let paused =
            !runtime_enhancements_enabled() || !marker_path()?.is_file() || pause_path()?.is_file();
        let payload = if paused {
            None
        } else {
            Some(load_payload(paths)?)
        };
        self.refresh_targets(&targets, port, payload.as_ref())
    }

    fn refresh_targets(
        &mut self,
        targets: &[CdpTarget],
        port: u16,
        payload: Option<&LoadedPayload>,
    ) -> Result<SkinRefresh, String> {
        // Finish the other windows even when one target disappears or fails verification.
        let mut status = SkinRefresh::Ready;
        let mut failures = Vec::new();
        for target in targets {
            match refresh_monitored_skin(target, port, payload, &mut self.injected) {
                Ok(SkinRefresh::Pending) => status = SkinRefresh::Pending,
                Ok(SkinRefresh::Ready) => {}
                Err(error) => failures.push(format!("Dream Skin target {}: {error}", target.id)),
            }
        }
        if failures.is_empty() {
            Ok(status)
        } else {
            Err(failures.join("\n"))
        }
    }
}

fn refresh_monitored_skin(
    target: &CdpTarget,
    port: u16,
    payload: Option<&LoadedPayload>,
    injected: &mut HashMap<String, InjectedTarget>,
) -> Result<SkinRefresh, String> {
    if let Some(payload) = payload {
        return refresh_skin_target(target, port, payload, injected);
    }
    let current = injected.get(&target.id);
    if current.is_some_and(|entry| entry.revision == "paused") {
        return Ok(SkinRefresh::Ready);
    }
    remove_target(
        target,
        port,
        current.and_then(|entry| entry.early_script_id.as_deref()),
    )?;
    injected.insert(
        target.id.clone(),
        InjectedTarget {
            revision: "paused".to_string(),
            early_script_id: None,
        },
    );
    Ok(SkinRefresh::Ready)
}

impl MonitorControl {
    fn channel() -> (Arc<Self>, mpsc::Receiver<()>) {
        // A single pending wake survives an in-flight request and coalesces repeated changes.
        let (wake, requests) = mpsc::sync_channel(1);
        let control = Arc::new(Self {
            paths: Mutex::new(None),
            wake,
        });
        (control, requests)
    }

    fn notify(&self) {
        if let Err(mpsc::TrySendError::Disconnected(())) = self.wake.try_send(()) {
            eprintln!("Codex renderer monitor stopped");
        }
    }
}

fn monitor_loop(control: Arc<MonitorControl>, requests: mpsc::Receiver<()>) {
    let mut monitor = RendererMonitorState::default();
    let mut delay = MONITOR_IDLE_INTERVAL;
    loop {
        let woken = match requests.recv_timeout(delay) {
            Ok(()) => true,
            Err(mpsc::RecvTimeoutError::Timeout) => false,
            Err(mpsc::RecvTimeoutError::Disconnected) => return,
        };
        let paths = control
            .paths
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone();
        if let Some(paths) = paths {
            delay = monitor.poll(&paths, try_read_session().as_ref(), woken);
        }
    }
}

fn ensure_monitor(paths: RuntimePaths) {
    let control = MONITOR.get_or_init(|| {
        let (control, requests) = MonitorControl::channel();
        let background = Arc::clone(&control);
        thread::Builder::new()
            .name("codex-renderer-monitor".to_string())
            .spawn(move || monitor_loop(background, requests))
            .expect("failed to start Codex renderer monitor");
        control
    });
    *control
        .paths
        .lock()
        .unwrap_or_else(|error| error.into_inner()) = Some(paths);
    control.notify();
}

fn wake_monitor() {
    if let Some(control) = MONITOR.get() {
        control.notify();
    }
}

fn verification_succeeded(results: &[Value], expected_revision: Option<&str>) -> bool {
    results.iter().any(|entry| {
        let result = &entry["result"];
        result["pass"].as_bool() == Some(true)
            && expected_revision
                .is_none_or(|revision| result["revision"].as_str() == Some(revision))
    })
}

fn verification_timeout_reason(last_error: &str, results: &[Value]) -> String {
    if results.iter().any(|entry| entry.get("result").is_some()) {
        "the skin could not be confirmed in the Codex window".to_string()
    } else if !last_error.is_empty() {
        last_error.to_string()
    } else {
        "no Codex main window was ready for verification".to_string()
    }
}

fn wait_for_verified(
    port: u16,
    timeout: Duration,
    expected_revision: Option<&str>,
) -> Result<Vec<Value>, String> {
    let deadline = Instant::now() + timeout;
    let mut last_results = Vec::new();
    let mut last_error = String::new();
    while Instant::now() < deadline {
        match list_targets(port) {
            Ok(targets) => {
                last_results.clear();
                last_error.clear();
                for target in targets
                    .into_iter()
                    .filter(|target| is_workspace_page(&target.url))
                {
                    match CdpSession::connect(&target, port).and_then(|mut session| {
                        session.enable()?;
                        let probe = session.evaluate(CODEX_PROBE_PAYLOAD)?;
                        if !codex_probe_succeeded(&probe) {
                            return Ok(None);
                        }
                        session.evaluate(VERIFY_PAYLOAD).map(Some)
                    }) {
                        Ok(Some(value)) => last_results.push(json!({
                            "targetId": target.id,
                            "result": value,
                        })),
                        Ok(None) => {}
                        Err(error) => last_error = error,
                    }
                }
                if verification_succeeded(&last_results, expected_revision) {
                    return Ok(last_results);
                }
            }
            Err(error) => last_error = error,
        }
        thread::sleep(Duration::from_millis(400));
    }
    let reason = verification_timeout_reason(&last_error, &last_results);
    Err(format!(
        "Dream Skin verification timed out: {}; last result: {}",
        reason,
        serde_json::to_string(&last_results).unwrap_or_default()
    ))
}

fn select_port() -> Result<u16, String> {
    select_port_with(probe_cdp_port).map_err(|error| error.to_string())
}

fn probe_cdp_port(address: (Ipv4Addr, u16)) -> std::io::Result<u16> {
    Ok(TcpListener::bind(address)?.local_addr()?.port())
}

fn select_port_with(
    mut probe: impl FnMut((Ipv4Addr, u16)) -> std::io::Result<u16>,
) -> std::io::Result<u16> {
    const LAST_PREFERRED_PORT: u16 = 9435;
    for port in DEFAULT_CDP_PORT..=LAST_PREFERRED_PORT {
        if let Ok(bound) = probe((Ipv4Addr::LOCALHOST, port)) {
            return Ok(bound);
        }
    }
    // Windows can exclude the entire preferred range. Ask the OS on the same loopback interface.
    probe((Ipv4Addr::LOCALHOST, 0))
}

fn path_eq(left: &Path, right: &Path) -> bool {
    #[cfg(target_os = "windows")]
    return windows_path_key(left).eq_ignore_ascii_case(&windows_path_key(right));
    #[cfg(not(target_os = "windows"))]
    return left == right;
}

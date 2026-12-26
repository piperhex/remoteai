/// Shared request boundary. Each response.create has its own authorization, history lease,
/// scheduling decision, usage capture and lifetime, just like an HTTP POST.
struct ProxyCall<'a, R: Runtime> {
    app: &'a tauri::AppHandle<R>,
    origin: RequestOrigin,
    method: Method,
    url: String,
    login: Option<official_login::Login>,
    headers: Vec<(String, String)>,
    remote: Option<SocketAddr>,
    upgraded: bool,
}

impl<'a, R: Runtime> ProxyCall<'a, R> {
    fn new(app: &'a tauri::AppHandle<R>, request: &Request, origin: RequestOrigin) -> Self {
        let mut headers = request
            .headers()
            .iter()
            .map(|header| (header.field.to_string(), header.value.to_string()))
            .collect();
        Self {
            app,
            origin,
            method: request.method().clone(),
            url: request.url().to_owned(),
            login: official_login::Login::extract(request.url(), &mut headers),
            headers,
            remote: request.remote_addr().copied(),
            upgraded: false,
        }
    }

    fn authorize(&self, upgrade: bool) -> Result<Option<String>, Box<UpstreamPayload>> {
        let is_loopback = self
            .remote
            .is_some_and(|address| address.ip().is_loopback());
        if !request_origin_allowed(self.origin, &self.url, &self.headers, is_loopback) {
            return Err(Box::new(error_payload(
                403,
                "This endpoint is not available on this connection.",
            )));
        }
        if let Some(login) = &self.login {
            return login.authorize(self.app, is_loopback);
        }
        let quota = !upgrade
            && self.method == Method::Get
            && lan_keys::is_quota_endpoint(request_path(&self.url));
        let key = lan_keys::authorize_request(self.app, &self.headers, is_loopback, quota)
            .map_err(|error| {
                let status = if matches!(error, lan_keys::LanKeyError::Unauthorized) {
                    401
                } else {
                    503
                };
                error_payload(status, error.to_string())
            })?;
        let Some(key) = key else { return Ok(None) };
        if quota {
            return Err(Box::new(lan_keys::quota_payload(&key)));
        }
        if self.method == Method::Post || upgrade {
            check_spending_limit(&key)?;
        }
        Ok(Some(key.id))
    }

    fn tier_override(&self) -> Option<ProxyServiceTier> {
        match self.origin {
            RequestOrigin::External => external_speed::current().override_tier(),
            RequestOrigin::Gui => {
                let thread_id = proxy_session_id(&self.headers);
                Some(gui_runtime::service_tier(self.app, thread_id.as_deref()))
            }
        }
    }

    fn dispatch<T>(
        &self,
        body: Vec<u8>,
        tier_override: Option<ProxyServiceTier>,
        deliver: impl FnOnce(UpstreamPayload, Option<&ProxySessionRequestGuard>) -> T,
    ) -> T {
        diagnostic_event(json!({
            "event": "request_received", "request": diagnostic_request_options(&body),
            "body": request_body_diagnostic(&body, serde_json::from_slice::<Value>(&body).ok().as_ref()),
            "headers": diagnostic_header_summary(&self.headers)
        }));
        let path = request_path(&self.url);
        // The final session write must precede release of the history lease.
        let _lease = if tracks_proxy_session(&self.method, path, &body) {
            match ensure_proxy_history(self.app).and_then(|_| history_persistence::enter()) {
                Ok(lease) => lease,
                Err(error) => return deliver(error_payload(503, error), None),
            }
        } else {
            None
        };
        let body = snapshot_request_service_tier(&self.method, path, body, tier_override);
        let session = match begin_tracked_proxy_session(ProxySessionRequest {
            method: &self.method,
            path,
            headers: &self.headers,
            remote_address: self.remote.map(|address| address.to_string()),
            service_tier: effective_proxy_service_tier(&body, None),
            body: &body,
        }) {
            Ok(session) => session,
            Err(error) => return deliver(error_payload(503, error), None),
        };
        let payload = self.forward(body, session.as_ref());
        deliver(payload, session.as_ref())
    }

    fn forward(
        &self,
        body: Vec<u8>,
        session: Option<&ProxySessionRequestGuard>,
    ) -> UpstreamPayload {
        let header_scope = session_http::RequestScope::enter(session);
        let send = || {
            handle_proxy_request(
                self.app,
                &self.method,
                &self.url,
                &self.headers,
                body,
                session.map(ProxySessionRequestGuard::session_id),
                session.map(ProxySessionRequestGuard::request_id),
            )
        };
        let result = if self.upgraded {
            responses_ws::guard_replay(send)
        } else {
            send()
        };
        drop(header_scope);
        let payload = result.unwrap_or_else(|error| {
            diagnostic_event(json!({
                "event": "request_failed",
                "errorId": error_messages::error_id(&error),
                "error": crate::error_logs::sanitize_diagnostic_message(&error)
            }));
            let message = match self.origin {
                RequestOrigin::Gui => error,
                RequestOrigin::External => upstream_error_message(&error),
            };
            error_payload(502, message)
        });
        let payload = attach_conversation_response_capture(payload, session);
        match self.origin {
            RequestOrigin::Gui => gui_capacity_retry::attach(payload, session),
            RequestOrigin::External => payload,
        }
    }
}

fn error_payload(status: u16, message: impl Into<String>) -> UpstreamPayload {
    json_payload(status, json!({ "error": { "message": message.into() } }))
}

fn check_spending_limit(
    key: &crate::models::LocalProxyLanApiKeySummary,
) -> Result<(), Box<UpstreamPayload>> {
    if key.remaining_usd == Some(0.0) {
        return Err(Box::new(json_payload(
            429,
            json!({"error": {
                "message": "This API key has reached its spending limit.",
                "type": "insufficient_quota", "code": "quota_exceeded"
            }}),
        )));
    }
    if key.needs_usage_review() {
        return Err(Box::new(error_payload(503,
            "Unconfirmed usage has reached this API key's review limit. Ask the owner to review usage and resume access."
        )));
    }
    Ok(())
}

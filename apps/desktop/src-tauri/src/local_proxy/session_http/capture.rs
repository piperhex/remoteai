use super::{persist_proxy_session, proxy_sessions, Headers, ProxySessionRequestGuard};
use crate::models::{ProxyRequestProtocol, ProxySessionHttpInfo};
use reqwest::header::HeaderMap;
use serde::{Deserialize, Serialize};
use std::{cell::RefCell, sync::Arc};
use zeroize::Zeroize;

/// Private to the selected request. A pair per field preserves repeated names and empty values.
#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HeaderDetails {
    pub(in crate::local_proxy) request_headers: Headers,
    pub(in crate::local_proxy) response_headers: Headers,
    pub(in crate::local_proxy) upstream: Vec<UpstreamExchange>,
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpstreamExchange {
    pub(in crate::local_proxy) request_headers: Headers,
    pub(in crate::local_proxy) response_headers: Headers,
    pub(in crate::local_proxy) status_code: Option<u16>,
}

impl HeaderDetails {
    pub(in crate::local_proxy) fn new(headers: &[(String, String)]) -> Self {
        Self {
            request_headers: headers.to_vec(),
            response_headers: Vec::new(),
            upstream: Vec::new(),
        }
    }
}

impl Drop for HeaderDetails {
    fn drop(&mut self) {
        self.request_headers.zeroize();
        self.response_headers.zeroize();
        for exchange in &mut self.upstream {
            exchange.request_headers.zeroize();
            exchange.response_headers.zeroize();
        }
    }
}

thread_local! {
    // Only the synchronous proxy worker reads this slot. The async transport owns its tracker.
    static CURRENT: RefCell<Option<Tracker>> = const { RefCell::new(None) };
}

pub(in crate::local_proxy) struct RequestScope(Option<Tracker>);

impl RequestScope {
    pub(in crate::local_proxy) fn enter(guard: Option<&ProxySessionRequestGuard>) -> Self {
        Self(CURRENT.with(|current| current.replace(guard.map(Tracker::new))))
    }
}

impl Drop for RequestScope {
    fn drop(&mut self) {
        CURRENT.with(|current| current.replace(self.0.take()));
    }
}

#[derive(Clone)]
pub(in crate::local_proxy) struct Tracker {
    session: String,
    request: u64,
}

impl Tracker {
    pub(super) fn new(guard: &ProxySessionRequestGuard) -> Self {
        Self {
            session: guard.session_id().to_owned(),
            request: guard.request_id(),
        }
    }

    pub(in crate::local_proxy) fn current() -> Option<Self> {
        CURRENT.with(|current| current.borrow().clone())
    }

    fn update(&self, apply: impl FnOnce(&mut ProxySessionHttpInfo, &mut Arc<HeaderDetails>)) {
        {
            let Ok(mut sessions) = proxy_sessions().lock() else {
                return;
            };
            let Some(request) = sessions.get_mut(&self.session).and_then(|session| {
                session
                    .requests
                    .iter_mut()
                    .find(|item| item.id == self.request)
            }) else {
                return;
            };
            let (Some(headers), Some(http)) = (&mut request.header_details, &mut request.http)
            else {
                return;
            };
            apply(http, headers);
        }
        persist_proxy_session(&self.session, Some(self.request));
    }

    fn update_headers(&self, apply: impl FnOnce(&mut ProxySessionHttpInfo, &mut HeaderDetails)) {
        self.update(|http, headers| {
            apply(http, Arc::make_mut(headers));
            http.header_revision = Some(http.header_revision.unwrap_or_default().saturating_add(1));
        });
    }

    pub(super) fn client_response(&self, headers: Headers) {
        self.update_headers(|_, details| details.response_headers = headers);
    }

    // Reused sockets carry no new upgrade headers. Keep the header revision unchanged.
    pub(in crate::local_proxy) fn reused_websocket(&self) {
        self.update(|http, _| http.protocol = Some(ProxyRequestProtocol::WebSocket));
    }

    pub(in crate::local_proxy) fn upstream_request(
        &self,
        protocol: ProxyRequestProtocol,
        headers: &HeaderMap,
    ) {
        let request_headers = fields(headers);
        self.update_headers(|http, details| {
            http.protocol = Some(protocol);
            details.upstream.push(UpstreamExchange {
                request_headers,
                ..Default::default()
            });
        });
    }

    pub(in crate::local_proxy) fn upstream_response(&self, response: &reqwest::Response) {
        let headers = fields(response.headers());
        let status = response.status().as_u16();
        // Retries and redirects are sequential within a single request worker.
        self.update_headers(|_, details| {
            if let Some(exchange) = details.upstream.last_mut() {
                exchange.status_code = Some(status);
                exchange.response_headers = headers;
            }
        });
    }
}

fn fields(headers: &HeaderMap) -> Headers {
    headers
        .iter()
        .map(|(name, value)| {
            // Header values are octets. Keep opaque non-UTF-8 bytes distinct instead of dropping them.
            let bytes = value.as_bytes();
            let text = std::str::from_utf8(bytes)
                .map(str::to_owned)
                .unwrap_or_else(|_| bytes.iter().copied().map(char::from).collect());
            (name.to_string(), text)
        })
        .collect()
}

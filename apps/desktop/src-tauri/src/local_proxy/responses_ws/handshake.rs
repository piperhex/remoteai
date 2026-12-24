//! Reuse reqwest's certificate validation and the application's per-target HTTP/SOCKS routing.
//! A handshake is only a GET. No model input is sent until every upgrade check has passed.
use super::*;
use crate::models::ProxyRequestProtocol;
use crate::system_proxy::{resolve_target, ResolvedProxy};
use reqwest::{header, header::HeaderMap, Method as HttpMethod, Url};
use tungstenite::handshake::client::generate_key;

pub(super) struct Route {
    pub(super) identity: Identity,
    turn_headers: HeaderMap,
}

/// A rejected upgrade keeps the existing HTTP fallback. A lost connection
/// during the handshake has only carried a GET, so no generation can have run.
#[derive(Debug)]
pub(super) enum OpenFailure {
    Rejected,
    Disconnected,
    Cancelled,
}

// Only per-turn metadata is allowed to vary on a reused socket. All provider
// headers, including credentials, are part of the identity.
#[derive(PartialEq, Eq)]
pub(super) struct Identity {
    target: String,
    model: String,
    url: Url,
    headers: HeaderMap,
    proxy: ResolvedProxy,
}

impl Route {
    pub(super) fn prepare(
        request: &RequestBuilder,
        target: Target<'_>,
        body: &Value,
    ) -> Option<Self> {
        let request = request.try_clone()?.build().ok()?;
        if request.method() != HttpMethod::POST {
            return None;
        }
        let url = request.url().clone();
        let proxy = tauri::async_runtime::block_on(resolve_target(&url)).ok()?;
        let mut headers = request.headers().clone();
        for name in [
            "content-length",
            "content-encoding",
            "content-type",
            "accept-encoding",
            "accept",
            "connection",
            "upgrade",
            "transfer-encoding",
            "sec-websocket-extensions",
            "sec-websocket-key",
            "sec-websocket-protocol",
            "sec-websocket-version",
        ] {
            headers.remove(name);
        }
        let target = match target {
            Target::Official(account) => format!("official:{account}"),
            Target::Provider(id) => format!("provider:{id}"),
        };
        let mut turn_headers = HeaderMap::new();
        for name in ["x-codex-turn-metadata", "x-client-request-id"] {
            if let Some(value) = headers.remove(name) {
                turn_headers.insert(name, value);
            }
        }
        let identity = Identity {
            target,
            url,
            headers,
            proxy,
            model: requested_model(body)?.to_owned(),
        };
        Some(Self {
            identity,
            turn_headers,
        })
    }

    pub(super) fn open(
        &self,
        affinity: Option<&official_affinity::Affinity>,
        control: &client::Control,
    ) -> Result<upstream::Socket, OpenFailure> {
        let mut headers = self.identity.headers.clone();
        headers.extend(self.turn_headers.clone());
        if let Some(affinity) = affinity {
            affinity.apply(&self.identity.url, &HttpMethod::POST, &mut headers);
        }
        let key = generate_key();
        let expected = derive_accept_key(key.as_bytes());
        headers.insert(
            header::CONNECTION,
            header::HeaderValue::from_static("Upgrade"),
        );
        headers.insert(
            header::UPGRADE,
            header::HeaderValue::from_static("websocket"),
        );
        headers.insert(
            header::SEC_WEBSOCKET_VERSION,
            header::HeaderValue::from_static("13"),
        );
        headers.insert(
            header::SEC_WEBSOCKET_KEY,
            key.parse().map_err(|_| OpenFailure::Rejected)?,
        );
        headers.append("openai-beta", header::HeaderValue::from_static(BETA));
        let tracker = session_http::Tracker::current();
        let timeout = response_header_timeout::current();
        tauri::async_runtime::block_on(async {
            let open = self.upgrade(headers, &expected, tracker, affinity);
            tokio::select! {
                biased;
                _ = control.stopped() => Err(OpenFailure::Cancelled),
                result = tokio::time::timeout(timeout, open) => result.map_err(|_| OpenFailure::Disconnected)?,
            }
        })
    }

    async fn upgrade(
        &self,
        headers: HeaderMap,
        expected: &str,
        tracker: Option<session_http::Tracker>,
        affinity: Option<&official_affinity::Affinity>,
    ) -> Result<upstream::Socket, OpenFailure> {
        let client = self
            .identity
            .proxy
            .clone()
            .apply(reqwest::Client::builder())
            .http1_only()
            .no_gzip()
            .no_zstd()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(UPSTREAM_CONNECT_TIMEOUT)
            .build()
            .map_err(|_| OpenFailure::Rejected)?;
        if let Some(tracker) = tracker.as_ref() {
            tracker.upstream_request(ProxyRequestProtocol::WebSocket, &headers);
        }
        let response = client
            .get(self.identity.url.clone())
            .headers(headers)
            .send()
            .await
            .map_err(classify_failure)?;
        if let Some(tracker) = tracker {
            tracker.upstream_response(&response);
        }
        if !valid_upgrade(&response, expected) {
            return Err(OpenFailure::Rejected);
        }
        if let Some(affinity) = affinity {
            affinity.observe(
                &self.identity.url,
                &HttpMethod::POST,
                reqwest::StatusCode::OK,
                response.headers(),
            );
        }
        let stream = response
            .upgrade()
            .await
            .map_err(|_| OpenFailure::Disconnected)?;
        Ok(upstream::Socket::start(stream).await)
    }
}

fn classify_failure(error: reqwest::Error) -> OpenFailure {
    use std::error::Error;
    let mut source = error.source();
    while let Some(cause) = source {
        if let Some(io) = cause.downcast_ref::<io::Error>() {
            return match io.kind() {
                io::ErrorKind::InvalidData
                | io::ErrorKind::InvalidInput
                | io::ErrorKind::PermissionDenied => OpenFailure::Rejected,
                _ => OpenFailure::Disconnected,
            };
        }
        source = cause.source();
    }
    if error.is_timeout() || error.is_connect() || error.is_request() {
        OpenFailure::Disconnected
    } else {
        OpenFailure::Rejected
    }
}

fn valid_upgrade(response: &reqwest::Response, expected: &str) -> bool {
    let headers = response.headers();
    let contains = |name, token: &str| {
        headers.get_all(name).iter().any(|value| {
            value.to_str().is_ok_and(|line| {
                line.split(',')
                    .any(|item| item.trim().eq_ignore_ascii_case(token))
            })
        })
    };
    response.status() == reqwest::StatusCode::SWITCHING_PROTOCOLS
        && contains(header::CONNECTION, "upgrade")
        && contains(header::UPGRADE, "websocket")
        && headers
            .get(header::SEC_WEBSOCKET_ACCEPT)
            .is_some_and(|value| value == expected)
        && !headers.contains_key(header::SEC_WEBSOCKET_EXTENSIONS)
        && !headers.contains_key(header::SEC_WEBSOCKET_PROTOCOL)
}

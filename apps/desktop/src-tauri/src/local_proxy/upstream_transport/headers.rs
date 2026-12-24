//! Observe each hop inside the streaming decompression layer. Observing after reqwest's built-in
//! decoder would lose the original Content-Encoding and Content-Length on compressed responses.
use crate::local_proxy::session_http::Tracker;
use crate::models::ProxyRequestProtocol;
use reqwest::{header, Body, RequestBuilder};
use tauri::http;
use tower::{service_fn, ServiceExt};
use tower_http::decompression::Decompression;

pub(super) async fn send(
    builder: RequestBuilder,
    tracker: Option<&Tracker>,
) -> reqwest::Result<reqwest::Response> {
    let (client, request) = builder.build_split();
    let request = http::Request::try_from(request?)?;
    // Only the official client opts into zstd. Other providers retain the gzip default.
    let zstd = request
        .headers()
        .get(header::ACCEPT_ENCODING)
        .is_some_and(|value| {
            value.to_str().is_ok_and(|encodings| {
                encodings
                    .split(',')
                    .any(|e| e.trim().eq_ignore_ascii_case("zstd"))
            })
        });
    let transport = service_fn(|request: http::Request<Body>| async {
        let mut request = reqwest::Request::try_from(request)?;
        if let Some(tracker) = tracker {
            set_http_defaults(&mut request);
            tracker.upstream_request(ProxyRequestProtocol::Http, request.headers());
        }
        let response = client.execute(request).await?;
        if let Some(tracker) = tracker {
            tracker.upstream_response(&response);
        }
        Ok::<_, reqwest::Error>(http::Response::<Body>::from(response))
    });
    let response = Decompression::new(transport)
        .no_br()
        .no_deflate()
        .zstd(zstd)
        .oneshot(request)
        .await?;
    Ok(response.map(Body::wrap).into())
}

fn set_http_defaults(request: &mut reqwest::Request) {
    // Materialize the HTTP/1 defaults on the outgoing request itself, after redirect processing.
    // The URL slice includes non-default ports and IPv6 brackets, but never credentials.
    use url::Position::{AfterPort, BeforeHost};
    let authority = &request.url()[BeforeHost..AfterPort];
    if let Ok(host) = header::HeaderValue::from_str(authority) {
        request.headers_mut().entry(header::HOST).or_insert(host);
    }
    request
        .headers_mut()
        .entry(header::ACCEPT)
        .or_insert(header::HeaderValue::from_static("*/*"));
}

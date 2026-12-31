//! Keep the legacy, non-secret history summary separate from selected-request header details.
mod capture;
mod storage;
mod wire;

use super::{
    header_value, persist_proxy_session, proxy_sessions, ProxySessionRequest,
    ProxySessionRequestGuard, UpstreamPayload,
};
use crate::models::ProxySessionHttpInfo;
pub(super) use capture::{HeaderDetails, RequestScope, Tracker};
pub(super) use storage::{load, seal, storage_key, Key};
pub(super) use wire::{record_wire_headers, respond};

type Headers = Vec<(String, String)>;

// Bulk reads, including old clients, must never include credentials or multipart boundaries.
fn media_type(value: &str) -> Option<&'static str> {
    let kind = value.split(';').next()?.trim();
    [
        "application/json",
        "text/event-stream",
        "multipart/form-data",
        "application/octet-stream",
        "text/plain",
        "text/html",
        "*/*",
    ]
    .into_iter()
    .find(|allowed| kind.eq_ignore_ascii_case(allowed))
}

fn content_type(value: Option<&str>) -> Headers {
    value
        .and_then(media_type)
        .map(|kind| ("Content-Type".into(), kind.into()))
        .into_iter()
        .collect()
}

fn add_number(out: &mut Headers, headers: &[(String, String)], name: &str) {
    if let Some(number) =
        header_value(headers, name).and_then(|value| value.trim().parse::<u64>().ok())
    {
        out.push((name.into(), number.to_string()));
    }
}

pub(super) fn request_info(request: &ProxySessionRequest<'_>) -> ProxySessionHttpInfo {
    let mut headers = content_type(header_value(request.headers, "content-type"));
    add_number(&mut headers, request.headers, "Content-Length");
    if let Some(accept) = header_value(request.headers, "accept") {
        let types: Vec<_> = accept.split(',').filter_map(media_type).take(8).collect();
        if !types.is_empty() {
            headers.push(("Accept".into(), types.join(", ")));
        }
    }
    ProxySessionHttpInfo {
        method: request.method.as_str().to_owned(),
        path: super::request_path(request.path).to_owned(),
        protocol: None,
        client_address: request.remote_address.clone(),
        header_revision: Some(1),
        request_headers: headers,
        response_headers: Vec::new(),
    }
}

pub(super) fn record_response(guard: &ProxySessionRequestGuard, payload: &UpstreamPayload) {
    let mut headers = content_type(payload.content_type.as_deref());
    add_number(&mut headers, &payload.response_headers, "Retry-After");
    let id = guard.request_id();
    if let Ok(mut sessions) = proxy_sessions().lock() {
        if let Some(request) = sessions
            .get_mut(guard.session_id())
            .and_then(|session| session.requests.iter_mut().find(|item| item.id == id))
        {
            request.status_code = Some(payload.status);
            if let Some(http) = &mut request.http {
                http.response_headers = headers;
            }
        }
    }
    // A streaming response may stay open for minutes before the first chunk arrives.
    persist_proxy_session(guard.session_id(), Some(id));
}

#[cfg(test)]
mod tests {
    use super::super::{
        attach_first_response_capture, begin_tracked_proxy_session, json_payload,
        list_proxy_session_requests_blocking, proxy_sessions, request_path, Method,
        ProxySessionRequest,
    };
    use serde_json::json;

    #[test]
    fn captures_the_final_status_by_request_without_persisting_secrets() {
        let id = uuid::Uuid::new_v4().to_string();
        let headers = vec![
            ("thread-id".into(), id.clone()),
            ("authorization".into(), "Bearer secret".into()),
            ("cookie".into(), "secret".into()),
            ("x-api-key".into(), "secret".into()),
            (
                "content-type".into(),
                "Application/JSON; boundary=secret".into(),
            ),
            ("accept".into(), "text/event-stream, secret".into()),
            ("Content-Length".into(), "2".into()),
        ];
        let begin = || {
            begin_tracked_proxy_session(ProxySessionRequest {
                method: &Method::Post,
                path: request_path("/v1/responses?token=secret"),
                headers: &headers,
                body: b"{}",
                remote_address: Some("127.0.0.1:5151".into()),
                service_tier: None,
            })
            .unwrap()
            .unwrap()
        };
        let first = begin();
        let second = begin();
        let list = || list_proxy_session_requests_blocking(&id).unwrap();
        assert!(list().iter().all(|request| request.status_code.is_none()));
        let mut payload = json_payload(429, json!({}));
        payload.response_headers = vec![
            ("Set-Cookie".into(), "secret".into()),
            ("retry-after".into(), "15".into()),
        ];
        let response = attach_first_response_capture(payload, Some(&second));
        assert_eq!(response.status, 429);
        drop(second);
        let summaries = list();
        assert_eq!(summaries[0].status_code, Some(429));
        assert_eq!(summaries[1].status_code, None);
        let wire = serde_json::to_value(&summaries[0]).unwrap();
        assert_eq!(wire["statusCode"], 429);
        assert_eq!(wire["statusText"], "Too Many Requests");
        assert_eq!(wire["http"]["method"], "POST");
        assert_eq!(wire["http"]["path"], "/v1/responses");
        assert_eq!(wire["http"]["clientAddress"], "127.0.0.1:5151");
        assert_eq!(
            wire["http"]["requestHeaders"],
            json!([
                ["Content-Type", "application/json"],
                ["Content-Length", "2"],
                ["Accept", "text/event-stream"]
            ])
        );
        assert_eq!(
            wire["http"]["responseHeaders"],
            json!([["Content-Type", "application/json"], ["Retry-After", "15"]])
        );
        assert!(!wire.to_string().contains("secret"));
        attach_first_response_capture(json_payload(502, json!({})), Some(&first));
        drop(first);
        assert_eq!(list()[1].status_code, Some(502));
        proxy_sessions().lock().unwrap().remove(&id);
    }
}

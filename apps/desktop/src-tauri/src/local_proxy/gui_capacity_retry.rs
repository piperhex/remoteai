//! Match an upstream capacity deadline to the latest inference request in this conversation.
use super::{ProxySessionRequestGuard, UpstreamBody, UpstreamPayload};
use serde_json::Value;
use std::io::{Cursor, Read};

mod stream;
const MAX_RETRY_MS: u64 = 180_000;

pub(super) fn attach(
    mut payload: UpstreamPayload,
    session: Option<&ProxySessionRequestGuard>,
) -> UpstreamPayload {
    let Some(session) = session else {
        return payload;
    };
    let event_stream = super::is_event_stream(payload.content_type.as_deref())
        || (payload.content_type.is_none() && session.expects_event_stream);
    if !event_stream {
        return payload;
    }
    let scope = (session.session_id().to_owned(), session.request_id());
    payload.body = match payload.body {
        UpstreamBody::Streaming(body) => {
            UpstreamBody::Streaming(Box::new(stream::Reader::new(body, scope)))
        }
        UpstreamBody::Buffered(bytes) => {
            let mut output = Vec::with_capacity(bytes.len());
            // Cursor reads cannot fail.
            match stream::Reader::new(Cursor::new(&bytes), scope).read_to_end(&mut output) {
                Ok(_) => UpstreamBody::Buffered(output),
                Err(_) => UpstreamBody::Buffered(bytes),
            }
        }
    };
    payload
}

fn capture(thread: &str, request_id: u64, delay: u64) {
    let Some(deadline) = (super::unix_millis() as u64).checked_add(delay) else {
        return;
    };
    if let Ok(mut sessions) = super::proxy_sessions().lock() {
        if let Some(request) = sessions
            .get_mut(thread)
            .and_then(|s| s.requests.back_mut())
            .filter(|request| request.id == request_id)
        {
            request.capacity_retry_at_ms.get_or_insert(deadline);
        }
    }
}

fn limit_retry(error: &mut Value) -> Option<u64> {
    if error["code"] != "server_is_overloaded" {
        return None;
    }
    if !error["headers"].is_object() {
        error["headers"] = serde_json::json!({});
    }
    let headers = error["headers"].as_object_mut()?;
    let header = |name| {
        headers
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
            .map(|(_, value)| value)
    };
    let seconds = header("retry-after");
    let delay = header("retry-after-ms")
        .and_then(|value| numeric_delay(value, 1.0))
        .or_else(|| numeric_delay(seconds?, 1000.0))
        .or_else(|| {
            let date = chrono::DateTime::parse_from_rfc2822(seconds?.as_str()?).ok()?;
            Some(
                date.signed_duration_since(chrono::Utc::now())
                    .num_milliseconds()
                    .max(0) as u64,
            )
        })
        .unwrap_or(MAX_RETRY_MS)
        .min(MAX_RETRY_MS);
    headers.retain(|key, _| {
        !key.eq_ignore_ascii_case("retry-after") && !key.eq_ignore_ascii_case("retry-after-ms")
    });
    headers.insert("retry-after-ms".into(), delay.to_string().into());
    headers.insert(
        "retry-after".into(),
        delay.div_ceil(1000).to_string().into(),
    );
    Some(delay)
}

fn numeric_delay(value: &Value, unit_ms: f64) -> Option<u64> {
    let number = value
        .as_f64()
        .or_else(|| value.as_str()?.trim().parse::<f64>().ok())?;
    (number.is_finite() && number >= 0.0).then(|| (number * unit_ms).ceil() as u64)
}

pub(crate) fn deadline(thread: &str) -> Option<u64> {
    super::proxy_sessions()
        .lock()
        .ok()?
        .get(thread)?
        .requests
        .back()?
        .capacity_retry_at_ms
        .filter(|at| u128::from(*at) > super::unix_millis())
}

#[cfg(test)]
mod tests {
    use super::super::begin_proxy_session_request;
    use super::*;
    use serde_json::json;

    #[test]
    fn gui_stream_forwards_the_capped_delay_and_exposes_only_its_live_request() {
        let id = uuid::Uuid::new_v4().to_string();
        let headers = [("thread-id".into(), id.clone())];
        let guard = begin_proxy_session_request(&headers, None, b"{}", None);
        let prefix = "event: response.output_text.delta\r\ndata: {\"delta\":\"server_is_overloaded\"}\r\n\r\n";
        let data = concat!("event: error\r\ndata: {\"type\":\"error\",\r\n",
            "data: \"error\":{\"code\":\"server_is_overloaded\",\"headers\":{\"retry-after\":\"310\"}}}\r\n\r\n");
        let bytes = format!("{prefix}{data}");
        let mut reader = stream::Reader::new(Cursor::new(bytes), (id.clone(), guard.request_id()));
        let mut output = String::new();
        let start = super::super::unix_millis() as u64;
        reader.read_to_string(&mut output).unwrap();
        assert!(output.starts_with(prefix));
        assert!(output.contains(r#""retry-after-ms":"180000""#));
        assert!(output.contains(r#""retry-after":"180""#));
        assert!(
            (start + MAX_RETRY_MS..=super::super::unix_millis() as u64 + MAX_RETRY_MS)
                .contains(&deadline(&id).unwrap())
        );
        let _next = begin_proxy_session_request(&headers, None, b"{}", None);
        assert_eq!(deadline(&id), None);
    }

    #[test]
    fn stream_overload_prefers_milliseconds_and_accepts_seconds() {
        let mut error = json!({"code":"server_is_overloaded",
            "headers":{"Retry-After":"310","retry-after-ms":"309980"}});
        assert_eq!(limit_retry(&mut error), Some(180000));
        assert_eq!(error["headers"]["retry-after"], "180");
        error["headers"]["retry-after-ms"] = "750".into();
        assert_eq!(limit_retry(&mut error), Some(750));
        error["headers"] = json!({"Retry-After": "17"});
        assert_eq!(limit_retry(&mut error), Some(17000));
        error["headers"] = json!({"retry-after": "0.75"});
        assert_eq!(limit_retry(&mut error), Some(750));
        error["headers"] = Value::Null;
        assert_eq!(limit_retry(&mut error), Some(180000));
        error["code"] = "other".into();
        assert_eq!(limit_retry(&mut error), None);
    }
}

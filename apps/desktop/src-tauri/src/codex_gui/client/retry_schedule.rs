//! Pair the engine's actual backoff with its public retry notification on the other pipe.
use chrono::{DateTime, Utc};
use serde_json::Value;
use std::collections::HashMap;
use std::time::Duration;
use tokio::sync::{watch, Mutex};

const MAX_PENDING: usize = 128;
const PIPE_SKEW: Duration = Duration::from_millis(80);
const MAX_AGE_MS: i64 = 1500;
#[derive(Default)]
pub(super) struct Schedules {
    entries: Mutex<HashMap<String, (String, i64, i64)>>,
    changes: watch::Sender<u64>,
}

fn duration_ms(text: &str) -> Option<i64> {
    let (n, unit) = text.split_at(text.find(|c: char| !(c.is_ascii_digit() || c == '.'))?);
    let multiplier = match unit {
        "s" => 1000.,
        "ms" => 1.,
        "µs" | "μs" | "us" => 0.001,
        "ns" => 0.000001,
        _ => return None,
    };
    let duration = n.parse::<f64>().ok()? * multiplier;
    (duration.is_finite() && duration < i64::MAX as f64).then(|| duration.ceil() as i64)
}

fn parse(line: &str) -> Option<(String, String, i64, i64)> {
    let log: Value = serde_json::from_str(line).ok()?;
    if !matches!(
        log["target"].as_str()?,
        "codex_core::responses_retry" | "codex_core::codex" | "codex_core::session::turn"
    ) {
        return None;
    }
    let f = &log["fields"];
    let msg = f["message"].as_str()?;
    let (attempt, delay) = if msg == "stream connection failed; waiting to retry" {
        ("waiting for network".into(), f["retry_delay"].as_str()?)
    } else {
        let detail = msg
            .strip_prefix("stream disconnected - retrying sampling request (")?
            .strip_suffix(")...")?;
        let (attempt, delay) = detail.split_once(" in ")?;
        (attempt.to_owned(), delay)
    };
    let at = DateTime::parse_from_rfc3339(log["timestamp"].as_str()?)
        .ok()?
        .timestamp_millis();
    Some((
        f["turn_id"].as_str()?.into(),
        attempt,
        at,
        at.checked_add(duration_ms(delay)?)?,
    ))
}

impl Schedules {
    pub(super) async fn observe(&self, line: &str) {
        let Some((id, attempt, at, deadline)) = parse(line) else {
            return;
        };
        let mut entries = self.entries.lock().await;
        entries.retain(|_, v| v.1 >= at - MAX_AGE_MS);
        if entries.len() >= MAX_PENDING {
            return;
        }
        entries.insert(id, (attempt, at, deadline));
        self.changes
            .send_modify(|generation| *generation = generation.wrapping_add(1));
    }

    pub(super) async fn attach(&self, params: &mut Value) {
        if params["willRetry"] != true || params["error"]["retryAtMs"].is_number() {
            return;
        }
        let Some(attempt) = params["error"]["message"]
            .as_str()
            .and_then(|m| m.strip_prefix("Reconnecting... "))
        else {
            return;
        };
        let Some(id) = params["turnId"].as_str() else {
            return;
        };
        let mut changes = self.changes.subscribe();
        let wait = async {
            loop {
                let mut entries = self.entries.lock().await;
                if entries.get(id).is_some_and(|(a, t, _)| {
                    a == attempt && (Utc::now().timestamp_millis() - t).abs() <= MAX_AGE_MS
                }) {
                    return entries.remove(id).map(|v| v.2);
                }
                drop(entries);
                changes.changed().await.ok()?;
            }
        };
        if let Ok(Some(at)) = tokio::time::timeout(PIPE_SKEW, wait).await {
            params["error"]["retryAtMs"] = at.into();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn matches_the_engine_deadline_only_to_the_same_attempt() {
        let s = Schedules::default();
        let now = Utc::now();
        let log = serde_json::json!({"target":"codex_core::responses_retry","timestamp":now.to_rfc3339(),
            "fields":{"message":"stream disconnected - retrying sampling request (3/5 in 1.25s)...","turn_id":"one"}});
        s.observe(&log.to_string()).await;
        let mut p = serde_json::json!({"turnId":"one","willRetry":true,"error":{"message":"Reconnecting... 3/5"}});
        s.attach(&mut p).await;
        assert_eq!(p["error"]["retryAtMs"], now.timestamp_millis() + 1250);
    }
}

//! Keep the error at the item boundary observed by the host, including while no viewer is attached.
use super::{client::Client, protocol::GuiEvent, turn_review};
use rusqlite::{params, Result};
use serde_json::{json, Value};
use std::path::Path;

pub(super) fn failed_activity(item: &Value) -> bool {
    item["status"] == "failed"
        || !item["error"].is_null()
        || !item["failure"].is_null()
        || item["success"] == false
        || (item["type"] == "commandExecution" && item["exitCode"].as_i64().is_some_and(|n| n != 0))
}

fn text_len(value: &Value) -> usize {
    value
        .as_str()
        .map_or(0, |s| s.trim_end().encode_utf16().count())
}

fn output_len(item: &Value) -> Option<usize> {
    match item["type"].as_str()? {
        "agentMessage" | "plan" => Some(text_len(&item["text"])),
        "reasoning" => Some(
            ["summary", "content"]
                .iter()
                .filter_map(|key| item[*key].as_array())
                .flatten()
                .map(text_len)
                .sum(),
        ),
        "commandExecution" | "fileChange" => Some(text_len(&item["aggregatedOutput"])),
        _ => None,
    }
}

pub(super) fn resumed(turn: &Value, event: &GuiEvent) -> bool {
    match event.method.as_str() {
        "item/agentMessage/delta"
        | "item/plan/delta"
        | "item/reasoning/summaryTextDelta"
        | "item/reasoning/textDelta" => text_len(&event.params["delta"]) > 0,
        "item/started" | "item/completed" => {
            let item = &event.params["item"];
            let previous = turn["items"]
                .as_array()
                .and_then(|items| items.iter().find(|i| i["id"] == item["id"]));
            matches!(
                item["type"].as_str(),
                Some("agentMessage" | "plan" | "reasoning")
            ) && output_len(item).is_some_and(|n| n > previous.and_then(output_len).unwrap_or(0))
        }
        _ => false,
    }
}

fn completion_record(
    event: &mut GuiEvent,
    live: Option<&Value>,
) -> Option<(String, String, Value)> {
    let turn = &event.params["turn"];
    let last = live.filter(|previous| previous["id"] == turn["id"]);
    let error = &turn["error"];
    if let Some(saved) = last.map(|previous| &previous["error"]).filter(|saved| {
        saved["eventId"].is_string()
            && saved["message"] == error["message"]
            && saved["additionalDetails"] == error["additionalDetails"]
    }) {
        event.params["turn"]["error"] = saved.clone();
        return None;
    }
    let mut failure = GuiEvent {
        id: None,
        method: "error".into(),
        params: json!({
            "threadId": event.params["threadId"], "turnId": turn["id"], "error": error, "willRetry": false
        }),
    };
    let anchor = turn["items"]
        .as_array()
        .is_some_and(|items| !items.is_empty())
        .then_some(turn)
        .or(last);
    let entry = record(&mut failure, anchor)?;
    event.params["turn"]["error"] = failure.params["error"].take();
    Some(entry)
}

fn record(event: &mut GuiEvent, live: Option<&Value>) -> Option<(String, String, Value)> {
    let p = &mut event.params;
    let thread = p["threadId"].as_str()?.to_owned();
    let id = p["turnId"]
        .as_str()
        .or_else(|| live.filter(|t| t["status"] == "inProgress")?["id"].as_str())?
        .to_owned();
    p["turnId"] = json!(id);
    if !p["error"].is_object() {
        p["error"] = json!({"message": ""});
    }
    let will_retry = p["willRetry"] == true;
    let error = &mut p["error"];
    error["eventId"] = json!(uuid::Uuid::new_v4().to_string());
    error["occurredAtMs"] = chrono::Utc::now().timestamp_millis().into();
    let items = live
        .filter(|t| t["id"] == id)
        .and_then(|t| t["items"].as_array());
    let last = items.and_then(|items| {
        items
            .iter()
            .enumerate()
            .rfind(|(_, item)| super::process_details::visible(item))
    });
    let mut row = json!({"id":error["eventId"],"afterItemId":last.map(|(_, item)| &item["id"]),
        "itemCount":last.map_or(0, |(index, _)| index + 1),"error":error,"willRetry":will_retry});
    if let Some(len) = last.and_then(|(_, item)| output_len(item)) {
        row["anchorOutputLength"] = json!(len);
    }
    Some((thread, id, row))
}

fn redact(text: &str) -> String {
    use regex::Regex;
    use std::sync::LazyLock;
    static CREDENTIAL: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r#"(?i)(\b(?:bearer|basic)\s+|"#,
            r#"["']?(?:api[-_]?key|access_token|refresh_token|token|password)["']?\s*[:=]\s*["']?)"#,
            r#"[^\s"',;&]+"#,
        )).unwrap()
    });
    static AUTHORITY: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)(https?://)[^/\s:@]+:[^/@\s]+@").unwrap());
    AUTHORITY
        .replace_all(
            &CREDENTIAL.replace_all(text, "${1}[redacted]"),
            "${1}[redacted]@",
        )
        .into_owned()
}

fn append(home: &Path, thread: &str, turn: &str, row: &Value) -> Result<()> {
    let mut saved = row.clone();
    for field in ["message", "additionalDetails"] {
        if let Some(text) = saved["error"][field].as_str() {
            saved["error"][field] = redact(text).into();
        }
    }
    let db = turn_review::open(home)?;
    db.execute(
        "INSERT OR IGNORE INTO request_errors(thread,turn,event,body) VALUES (?1,?2,?3,?4)",
        params![thread, turn, row["id"].as_str(), saved.to_string()],
    )?;
    Ok(())
}

impl Client {
    pub(super) async fn record_request_error(&self, event: &mut GuiEvent) {
        let Some(thread) = event.params["threadId"].as_str().map(str::to_owned) else {
            return;
        };
        let entry = self.error_history_record(&thread, |live| {
            if event.method == "turn/completed" {
                completion_record(event, live)
            } else {
                record(event, live)
            }
        });
        let Some((thread, turn, row)) = entry else {
            return;
        };
        let home = self.home.clone();
        if !matches!(
            tauri::async_runtime::spawn_blocking(move || append(&home, &thread, &turn, &row)).await,
            Ok(Ok(()))
        ) {
            eprintln!("Codex GUI could not save a conversation error");
        }
    }
}

pub(super) fn restore(home: &Path, thread: &mut Value) -> Result<()> {
    let Some(id) = thread["id"].as_str().map(str::to_owned) else {
        return Ok(());
    };
    let Some(turns) = thread["turns"].as_array_mut().filter(|t| !t.is_empty()) else {
        return Ok(());
    };
    let Some(db) = turn_review::existing(home)? else {
        return Ok(());
    };
    let mut query =
        db.prepare("SELECT body FROM request_errors WHERE thread=?1 AND turn=?2 ORDER BY rowid")?;
    for turn in turns {
        let mut records = Vec::new();
        for row in query.query_map(params![id, turn["id"].as_str()], |r| r.get::<_, String>(0))? {
            let mut row: Value =
                serde_json::from_str(&row?).map_err(|_| rusqlite::Error::InvalidQuery)?;
            if row["willRetry"] == true
                && turn["status"] == "inProgress"
                && turn["retryError"]["eventId"] != row["id"]
            {
                row["recovered"] = true.into();
            }
            records.push(row);
        }
        if !records.is_empty() {
            turn["requestErrors"] = Value::Array(records);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stored_diagnostics_preserve_the_reason_without_credentials() {
        assert_eq!(
            redact("502\nBearer SECRET url=https://user:pass@host?token=sensitive"),
            "502\nBearer [redacted] url=https://[redacted]@host?token=[redacted]"
        );
    }

    #[test]
    fn reopening_restores_every_attempt_at_its_original_position() {
        let home = tempfile::tempdir().unwrap();
        let live = json!({"id":"turn","status":"inProgress","items":[
            {"id":"progress","type":"agentMessage","phase":"commentary","text":"中🙂"},
            {"id":"placeholder","type":"reasoning","summary":[]}]});
        for (retry, message) in [(true, "HTTP 502"), (true, "HTTP 502"), (false, "HTTP 403")] {
            let mut event = GuiEvent {
                id: None,
                method: "error".into(),
                params: json!({"threadId":"a","willRetry":retry,"error":{"message":message}}),
            };
            let (thread, turn, row) = record(&mut event, Some(&live)).unwrap();
            append(home.path(), &thread, &turn, &row).unwrap();
            append(home.path(), &thread, &turn, &row).unwrap();
        }
        let mut read = json!({"id":"a","turns":[{"id":"turn","status":"completed","items":[
            {"id":"progress","type":"agentMessage","phase":"commentary","text":"中🙂abc"}]}, {"id":"next","items":[]}]});
        restore(home.path(), &mut read).unwrap();
        super::super::process_details::summarize_thread(&mut read);
        assert_eq!(read["turns"][0]["items"][0]["text"], "中🙂abc");
        let errors = read["turns"][0]["requestErrors"].as_array().unwrap();
        assert_eq!(errors.len(), 3);
        assert!(errors
            .iter()
            .all(|e| e["afterItemId"] == "progress" && e["anchorOutputLength"] == 3));
        assert_eq!(errors[2]["willRetry"], false);
        assert!(read["turns"][1]["requestErrors"].is_null());
    }
}

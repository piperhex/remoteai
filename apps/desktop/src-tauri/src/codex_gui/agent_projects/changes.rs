//! Present confirmed project edits with the same diff used by CLI conversations.
//! This projection is for display only. Never journal the other PC's files for rollback on the agent.
use super::settings::SERVER;
use serde_json::{json, Value};

pub(in crate::codex_gui) fn show(value: &mut Value) {
    if let Some(item) = value.get_mut("item") {
        project_edit(item);
    }
    if let Some(turn) = value.get_mut("turn") {
        show_turn(turn);
    }
    if let Some(turns) = value
        .pointer_mut("/thread/turns")
        .and_then(Value::as_array_mut)
    {
        turns.iter_mut().for_each(show_turn);
    }
    if let Some(turns) = value.get_mut("data").and_then(Value::as_array_mut) {
        turns.iter_mut().for_each(show_turn);
    }
}

fn show_turn(turn: &mut Value) {
    if let Some(items) = turn.get_mut("items").and_then(Value::as_array_mut) {
        items.iter_mut().for_each(project_edit);
    }
}

fn project_edit(item: &mut Value) {
    if item["type"] != "mcpToolCall"
        || item["server"] != SERVER
        || item["status"] != "completed"
        || !item["error"].is_null()
        || !matches!(
            item["tool"].as_str(),
            Some("project_edit" | "project_write")
        )
    {
        return;
    }
    let args = &item["arguments"];
    let (Some(path), Some(text)) = (args["path"].as_str(), args["text"].as_str()) else {
        return;
    };
    let Some(receipt) = item
        .pointer("/result/content/0/text")
        .and_then(Value::as_str)
        .and_then(|text| serde_json::from_str::<Value>(text).ok())
    else {
        return;
    };
    if receipt["revision"].as_str().is_none_or(str::is_empty) || path.is_empty() {
        return;
    }
    let mut diff = String::new();
    let added = item["tool"] == "project_write" && args["revision"].is_null();
    if let Some(old) = args["oldText"]
        .as_str()
        .filter(|_| item["tool"] == "project_edit")
    {
        diff.push_str("@@ @@");
        extend(&mut diff, old, '-');
        extend(&mut diff, text, '+');
    } else if added {
        diff.push_str("@@ @@");
        extend(&mut diff, text, '+');
    }
    let kind = if added { "add" } else { "update" };
    *item = json!({"id":item["id"],"type":"fileChange","status":"completed",
        "changes":[{"path":path,"kind":{"type":kind},"diff":diff}]});
}

fn extend(diff: &mut String, text: &str, sign: char) {
    for line in text.lines() {
        diff.push('\n');
        diff.push(sign);
        diff.push_str(line);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_confirmed_project_edits_appear_as_changes_in_live_and_saved_turns() {
        let call = json!({"type":"mcpToolCall","id":"edit","server":SERVER,"tool":"project_edit",
            "arguments":{"path":"src/message.ts","oldText":"old","text":"new"},
            "result":{"content":[{"type":"text","text":"{\"revision\":\"updated\"}"}]},"status":"completed"});
        let mut data =
            json!({"item":call,"thread":{"turns":[{"items":[call]}]},"data":[{"items":[call]}]});
        show(&mut data);
        assert_eq!(data["item"]["changes"][0]["diff"], "@@ @@\n-old\n+new");
        assert_eq!(data["item"], data["thread"]["turns"][0]["items"][0]);
        assert_eq!(data["item"], data["data"][0]["items"][0]);
        for (field, value) in [
            ("status", json!("failed")),
            ("server", json!("third-party")),
            ("error", json!({"message":"rejected"})),
            ("result", Value::Null),
        ] {
            let mut item = call.clone();
            item[field] = value;
            project_edit(&mut item);
            assert_eq!(item["type"], "mcpToolCall");
        }
    }
}

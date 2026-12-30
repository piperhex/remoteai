//! Accept completed Responses and Chat Completions output only. Ignore reasoning,
//! tool calls, identifiers, metadata and any text in server error envelopes.
use super::{Failure, Result};
use serde_json::Value;

fn response_text(value: &Value) -> String {
    if let Some(text) = value["output_text"].as_str() {
        return text.into();
    }
    value["output"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|item| item["type"] == "message")
        .filter_map(|item| item["content"].as_array())
        .flatten()
        .filter(|part| part["type"] == "output_text")
        .filter_map(|part| part["text"].as_str())
        .collect()
}

fn check(value: &Value) -> Result<()> {
    if !value["error"].is_null()
        || matches!(
            value["status"].as_str(),
            Some("incomplete" | "failed" | "cancelled")
        )
        || matches!(
            value["choices"][0]["finish_reason"].as_str(),
            Some("length" | "content_filter" | "tool_calls")
        )
    {
        return Err(Failure::InvalidReply);
    }
    Ok(())
}

fn buffered(value: &Value) -> Result<String> {
    check(value)?;
    if let Some(text) = value["choices"][0]["message"]["content"].as_str() {
        return Ok(text.into());
    }
    Ok(response_text(value))
}

#[derive(Default)]
struct Stream {
    answer: String,
    complete: bool,
    chat: bool,
}

impl Stream {
    fn event(&mut self, line: &str) -> Result<()> {
        if line == "[DONE]" {
            self.complete |= self.chat;
            return Ok(());
        }
        let event: Value = serde_json::from_str(line).map_err(|_| Failure::InvalidReply)?;
        check(&event)?;
        match event["type"].as_str() {
            Some("response.output_text.delta") => self
                .answer
                .push_str(event["delta"].as_str().unwrap_or_default()),
            Some("response.output_text.done") => {
                if let Some(text) = event["text"].as_str() {
                    self.answer = text.into();
                }
            }
            Some("response.completed") => {
                check(&event["response"])?;
                self.complete = true;
                let text = response_text(&event["response"]);
                if !text.is_empty() {
                    self.answer = text;
                }
            }
            Some("response.incomplete" | "response.failed" | "error") => {
                return Err(Failure::InvalidReply)
            }
            _ => {
                if let Some(text) = event["choices"][0]["delta"]["content"].as_str() {
                    self.chat = true;
                    self.answer.push_str(text);
                }
                self.complete |= event["choices"][0]["finish_reason"] == "stop";
            }
        }
        Ok(())
    }
}

pub(super) fn parse(bytes: &[u8]) -> Result<String> {
    let body = std::str::from_utf8(bytes)
        .map_err(|_| Failure::InvalidReply)?
        .trim();
    let answer = if body.starts_with('{') {
        let value = serde_json::from_str(body).map_err(|_| Failure::InvalidReply)?;
        buffered(&value)?
    } else {
        let mut stream = Stream::default();
        for data in body
            .lines()
            .filter_map(|line| line.trim().strip_prefix("data:"))
        {
            stream.event(data.trim())?;
        }
        if !stream.complete {
            return Err(Failure::InvalidReply);
        }
        stream.answer
    };
    if answer.trim().is_empty() || answer.len() > 64 * 1024 {
        return Err(Failure::InvalidReply);
    }
    Ok(answer)
}

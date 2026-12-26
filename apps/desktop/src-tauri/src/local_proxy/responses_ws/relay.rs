//! Feed the existing stream observers before writing each Responses event to the CLI.
use super::*;
use recovery::{Checkpoint, Retry};
use std::io::Cursor;
use upstream::DisconnectReason;

pub(super) type Result<T> = std::result::Result<T, tungstenite::Error>;
type Completed = Option<(String, Vec<Value>)>;

pub(super) enum Delivery {
    Complete(String, Vec<Value>),
    Stopped(Stopped),
    Reported,
    Retry(Retry),
}

#[derive(Default)]
pub(super) struct Stopped {
    pub(super) items: Vec<Value>,
    pub(super) acknowledged: bool,
}

pub(super) fn reject(socket: &Downstream, status: u16, code: &str) -> Result<()> {
    socket.send(&json!({
        "type":"error", "status":status,
        "error":{"type":"invalid_request_error", "code":code, "message":code}
    }))
}

pub(super) fn interrupted(
    socket: &Downstream,
    url: &str,
    reason: Option<DisconnectReason>,
) -> Result<()> {
    let gui = gui_routing::upstream_path(url).is_some();
    let message = if gui {
        "client.proxyWebSocket.interrupted"
    } else {
        copy::interrupted()
    };
    let mut event = json!({
        "type":"error", "status":400, "error":{
            "type":"invalid_request_error", "code":"upstream_disconnected", "message":message
        }
    });
    if let (true, Some(reason)) = (gui, reason) {
        event["error"]["proxy_reason"] = json!(reason);
    }
    socket.send(&event)
}

pub(super) fn reject_payload(
    socket: &Downstream,
    payload: UpstreamPayload,
    url: &str,
) -> Result<()> {
    let UpstreamBody::Buffered(bytes) = payload.body else {
        return reject(socket, payload.status, "upstream_error");
    };
    let mut value: Value = serde_json::from_slice(&bytes).unwrap_or_default();
    let Some(error) = value.get_mut("error").filter(|value| value.is_object()) else {
        return reject(socket, payload.status, "upstream_error");
    };
    if error["code"] == "upstream_disconnected" {
        let reason = match transport::failure() {
            Some(upstream::SendFailure::Ambiguous(reason)) => reason,
            _ => None,
        };
        return interrupted(socket, url, reason);
    }
    socket.send(&json!({"type":"error","status":payload.status,"error":error.take()}))
}

pub(super) fn prewarm(socket: &Downstream, id: &str) -> Result<()> {
    socket.send(&json!({"type":"response.created","response":{"id":id,"status":"in_progress"}}))?;
    socket.send(&json!({"type":"response.completed",
        "response":{"id":id,"status":"completed","output":[]}}))
}

pub(super) struct Relay<'a> {
    pub(super) socket: &'a Downstream,
    pub(super) url: &'a str,
    pub(super) recovery: &'a Recovery,
}

impl Relay<'_> {
    pub(super) fn deliver(
        &self,
        payload: UpstreamPayload,
        session: Option<&ProxySessionRequestGuard>,
    ) -> Result<Delivery> {
        if self.socket.control.closed.is_cancelled() {
            return Err(tungstenite::Error::ConnectionClosed);
        }
        if matches!(transport::failure(), Some(upstream::SendFailure::Cancelled))
            && self.socket.control.steer.is_cancelled()
        {
            return Ok(Delivery::Stopped(Stopped::default()));
        }
        let payload = attach_first_response_capture(payload, session);
        let payload =
            attach_proxy_error_capture(attach_diagnostic_response(payload, self.url), self.url);
        if !status_ok(payload.status) {
            if matches!(transport::failure(), Some(upstream::SendFailure::Unsent)) {
                return Ok(Delivery::Retry(Retry::Unsent));
            }
            if self.recovery.recovering() && payload.status >= 500 {
                interrupted(self.socket, self.url, self.recovery.last_disconnect())?;
                return Ok(Delivery::Reported);
            }
            reject_payload(self.socket, payload, self.url)?;
            return Ok(Delivery::Reported);
        }
        let stream = payload
            .content_type
            .as_deref()
            .is_none_or(|kind| is_event_stream(Some(kind)));
        let source: Box<dyn Read + Send> = match payload.body {
            UpstreamBody::Buffered(bytes) => Box::new(Cursor::new(bytes)),
            UpstreamBody::Streaming(reader) => reader,
        };
        self.stream(Events::new(source, stream))
    }

    fn stream(&self, mut events: Events) -> Result<Delivery> {
        let websocket = transport::streaming();
        let mut output = Output::default();
        loop {
            let mut event = match events.next() {
                Ok(event) => event,
                Err(error) => return self.disconnect(error, output),
            };
            if websocket {
                match event["type"].as_str() {
                    Some("response.created") => self.created(&event)?,
                    Some("response.interrupt.accepted") => {
                        self.acknowledge(&mut output, event)?;
                        continue;
                    }
                    Some("response.interrupt.failed") => return self.stop(output),
                    Some("response.incomplete")
                        if event["response"]["incomplete_details"]["reason"] == "interrupted"
                            && self.socket.control.steer.is_cancelled() =>
                    {
                        return self.interrupted_response(event, output);
                    }
                    // A provider may continue emitting old text even after accepting
                    // the interrupt. Keep observing finalized items and the terminal.
                    Some("response.output_text.delta") if output.acknowledged => continue,
                    _ => {}
                }
            }
            output.observe(&event);
            self.forward(&mut event)?;
            match event["type"].as_str() {
                Some("response.completed" | "response.done") => {
                    self.socket.control.record("completed");
                    return Ok(match complete(event, output.items) {
                        Some((id, items)) => Delivery::Complete(id, items),
                        None => Delivery::Reported,
                    });
                }
                Some(
                    "error" | "response.failed" | "response.incomplete" | "response.cancelled",
                ) => return Ok(Delivery::Reported),
                _ => {}
            }
        }
    }

    fn created(&self, event: &Value) -> Result<()> {
        let Some(id) = event["response"]["id"].as_str().filter(|id| !id.is_empty()) else {
            return Ok(());
        };
        if !self.recovery.continuing() {
            self.socket.bind(id)?;
        }
        transport::created(id);
        Ok(())
    }

    fn acknowledge(&self, output: &mut Output, mut event: Value) -> Result<()> {
        if output.acknowledged {
            return Ok(());
        }
        output.acknowledged = true;
        event["response_id"] = self.socket.visible_id()?.into();
        self.forward(&mut event)
    }

    fn interrupted_response(&self, mut event: Value, output: Output) -> Result<Delivery> {
        let id = self
            .socket
            .visible_id()?
            .ok_or(tungstenite::Error::ConnectionClosed)?;
        if !transport::steered(&event) {
            interrupted(self.socket, self.url, None)?;
            return Ok(Delivery::Reported);
        }
        event["response"]["id"] = id.clone().into();
        self.socket.control.record("upstream");
        self.forward(&mut event)?;
        Ok(Delivery::Complete(id, output.finished()))
    }

    fn stop(&self, output: Output) -> Result<Delivery> {
        if output.unsafe_event {
            interrupted(self.socket, self.url, None)?;
            return Ok(Delivery::Reported);
        }
        Ok(Delivery::Stopped(Stopped {
            acknowledged: output.acknowledged,
            items: output.finished(),
        }))
    }

    fn forward(&self, event: &mut Value) -> Result<()> {
        // The CLI treats server failures as permission to resubmit outside
        // our budget, and would lose the instructions for this continuation.
        if self.recovery.recovering() && invites_replay(event) {
            return interrupted(self.socket, self.url, self.recovery.last_disconnect());
        }
        if self.recovery.continuing() {
            // The CLI still sees a single response during a continuation.
            if matches!(
                event["type"].as_str(),
                Some("response.created" | "response.in_progress")
            ) {
                return Ok(());
            }
            if let Some(index) = event["output_index"].as_u64() {
                event["output_index"] = index.saturating_add(self.recovery.offset()).into();
            }
        }
        self.socket.send(event)
    }

    fn disconnect(&self, error: io::Error, mut output: Output) -> Result<Delivery> {
        let reason = upstream::disconnect_reason(&error);
        let recoverable = upstream::recoverable(&error);
        if self.socket.control.steer.is_cancelled() {
            if recoverable {
                return self.stop(output);
            }
            // Never finalize a discarded partial item after a protocol failure.
            interrupted(self.socket, self.url, reason)?;
            return Ok(Delivery::Reported);
        }
        let bare_opening = output.partial.bare_opening();
        let item = output.partial.interrupted();
        diagnostic_event(json!({
            "event":"responses_stream_interrupted","kind":format!("{:?}",error.kind()),
            "partialText":item.is_some(), "openText":output.text_open, "bareOpening":bare_opening,
            "unsafeEvent":output.unsafe_event, "recoverableTransport":recoverable
        }));
        let partial = item.is_some();
        if let Some(mut event) = item {
            let index = event["output_index"].as_u64().unwrap_or_default();
            self.forward(&mut event)?;
            output.items.push((index, event["item"].take()));
        }
        let lost_text = output.text_open && !partial && !bare_opening;
        if output.unsafe_event || lost_text || !recoverable {
            interrupted(self.socket, self.url, reason)?;
            return Ok(Delivery::Reported);
        }
        output.items.sort_by_key(|(index, _)| *index);
        Ok(Delivery::Retry(Retry::Stream(Checkpoint {
            partial,
            items: output.items.into_iter().map(|(_, item)| item).collect(),
            next_index: output.next_index,
            reason,
        })))
    }
}

fn invites_replay(event: &Value) -> bool {
    match event["type"].as_str() {
        Some("error") => event["status"].as_u64().is_some_and(|status| status >= 500),
        Some("response.failed") => {
            let error = &event["response"]["error"];
            error["code"] == "server_error" || error["type"] == "server_error"
        }
        _ => false,
    }
}

#[derive(Default)]
struct Output {
    items: Vec<(u64, Value)>,
    acknowledged: bool,
    partial: partial::PartialText,
    next_index: u64,
    text_open: bool,
    unsafe_event: bool,
}

impl Output {
    /// Only output_item.done reached the CLI as a usable item. Never infer
    /// execution from a partial item in the terminal response's output list.
    fn finished(mut self) -> Vec<Value> {
        self.items.sort_by_key(|(index, _)| *index);
        self.items
            .into_iter()
            .map(|(_, item)| item)
            .filter(|item| {
                item.get("status")
                    .is_none_or(|status| status == "completed")
            })
            .collect()
    }

    fn observe(&mut self, event: &Value) {
        self.unsafe_event |= !recovery::safe_event(event);
        self.partial.observe(event);
        let index = event["output_index"]
            .as_u64()
            .unwrap_or(self.items.len() as u64);
        match event["type"].as_str() {
            Some("response.output_item.added") => {
                self.unsafe_event |= self.text_open;
                self.text_open = event["item"]["type"] == "message";
                self.next_index = self.next_index.max(index.saturating_add(1));
            }
            Some("response.output_text.delta") => self.text_open = true,
            Some("response.output_item.done") if event["item"].is_object() => {
                self.text_open = false;
                self.items.push((index, event["item"].clone()));
                self.next_index = self.next_index.max(index.saturating_add(1));
            }
            _ => {}
        }
    }
}

fn complete(mut event: Value, mut items: Vec<(u64, Value)>) -> Completed {
    let response = &mut event["response"];
    let id = response.get("id")?.as_str()?.to_owned();
    if id.is_empty()
        || response["status"]
            .as_str()
            .is_some_and(|status| status != "completed")
    {
        return None;
    }
    // Codex can ask the server to exclude the output from the terminal event.
    if let Value::Array(output) = response["output"].take() {
        if output.len() >= items.len() {
            return Some((id, output));
        }
    }
    // Parallel tool calls can finish in a different order from their output slots.
    items.sort_by_key(|(index, _)| *index);
    Some((id, items.into_iter().map(|(_, item)| item).collect()))
}

struct Events {
    reader: BufReader<Box<dyn Read + Send>>,
    stream: bool,
    pending: VecDeque<Value>,
}

impl Events {
    fn new(reader: Box<dyn Read + Send>, stream: bool) -> Self {
        Self {
            reader: BufReader::new(reader),
            stream,
            pending: VecDeque::new(),
        }
    }

    fn next(&mut self) -> io::Result<Value> {
        if self.stream {
            return read_event(&mut self.reader);
        }
        if self.pending.is_empty() {
            // Some HTTP providers return a complete object even for stream:true.
            let response: Value =
                serde_json::from_reader(self.reader.by_ref().take(MAX_MESSAGE as u64))?;
            let id = response["id"].as_str().ok_or(io::ErrorKind::InvalidData)?;
            self.pending
                .push_back(json!({"type":"response.created","response":{"id":id}}));
            if let Some(items) = response["output"].as_array() {
                for (index, item) in items.iter().enumerate() {
                    self.pending.push_back(json!({"type":"response.output_item.done","output_index":index,"item":item}));
                }
            }
            let kind = match response["status"].as_str() {
                Some("failed") => "response.failed",
                Some("incomplete") => "response.incomplete",
                _ => "response.completed",
            };
            self.pending
                .push_back(json!({"type":kind,"response":response}));
        }
        self.pending
            .pop_front()
            .ok_or_else(|| io::ErrorKind::UnexpectedEof.into())
    }
}

fn read_event(reader: &mut impl BufRead) -> io::Result<Value> {
    let mut data = String::new();
    let mut line = String::new();
    loop {
        line.clear();
        let remaining = MAX_MESSAGE.saturating_sub(data.len());
        let count = reader
            .by_ref()
            .take(remaining as u64 + 1)
            .read_line(&mut line)?;
        if count > remaining {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let line = line.trim_end_matches(['\n', '\r']);
        if let Some(part) = line.strip_prefix("data:") {
            data.push_str(part.trim_start());
            data.push('\n');
        } else if line.is_empty() && !data.is_empty() {
            return Ok(serde_json::from_str(&data)?);
        }
        if count == 0 {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
    }
}

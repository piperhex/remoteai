//! Feed the existing stream observers before writing each Responses event to the CLI.
use super::*;
use std::io::Cursor;

pub(super) type Result<T> = std::result::Result<T, tungstenite::Error>;
type Completed = Option<(String, Vec<Value>)>;

fn send(socket: &mut ClientSocket, event: &Value) -> Result<()> {
    socket.send(Message::Text(event.to_string().into()))
}

pub(super) fn reject(socket: &mut ClientSocket, status: u16, code: &str) -> Result<()> {
    send(
        socket,
        &json!({
            "type":"error", "status":status,
            "error":{"type":"invalid_request_error", "code":code, "message":code}
        }),
    )
}

fn interrupted(socket: &mut ClientSocket, url: &str) -> Result<()> {
    let message = if gui_routing::upstream_path(url).is_some() {
        "client.proxyWebSocket.interrupted"
    } else {
        copy::interrupted()
    };
    send(
        socket,
        &json!({
            "type":"error", "status":400, "error":{
                "type":"invalid_request_error", "code":"upstream_disconnected", "message":message
            }
        }),
    )
}

pub(super) fn reject_payload(
    socket: &mut ClientSocket,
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
        return interrupted(socket, url);
    }
    send(
        socket,
        &json!({"type":"error","status":payload.status,"error":error.take()}),
    )
}

pub(super) fn prewarm(socket: &mut ClientSocket, id: &str) -> Result<()> {
    send(
        socket,
        &json!({"type":"response.created","response":{"id":id,"status":"in_progress"}}),
    )?;
    send(
        socket,
        &json!({"type":"response.completed",
        "response":{"id":id,"status":"completed","output":[]}}),
    )
}

pub(super) fn deliver(
    socket: &mut ClientSocket,
    url: &str,
    payload: UpstreamPayload,
    session: Option<&ProxySessionRequestGuard>,
) -> Result<Completed> {
    let payload = attach_first_response_capture(payload, session);
    let payload = attach_proxy_error_capture(attach_diagnostic_response(payload, url), url);
    if !status_ok(payload.status) {
        reject_payload(socket, payload, url)?;
        return Ok(None);
    }
    let stream = payload
        .content_type
        .as_deref()
        .is_none_or(|kind| is_event_stream(Some(kind)));
    let source: Box<dyn Read + Send> = match payload.body {
        UpstreamBody::Buffered(bytes) => Box::new(Cursor::new(bytes)),
        UpstreamBody::Streaming(reader) => reader,
    };
    let mut events = Events::new(source, stream);
    let mut output = Vec::new();
    let mut partial = partial::PartialText::default();
    loop {
        let event = match events.next() {
            Ok(event) => event,
            Err(error) => {
                // No synthetic retryable 5xx after a possibly executed request.
                let item = partial.interrupted();
                diagnostic_event(json!({
                    "event":"responses_stream_interrupted","kind":format!("{:?}",error.kind()),
                    "partialText":item.is_some()
                }));
                if let Some(item) = item {
                    send(socket, &item)?;
                }
                interrupted(socket, url)?;
                return Ok(None);
            }
        };
        send(socket, &event)?;
        partial.observe(&event);
        match event["type"].as_str() {
            Some("response.output_item.done") if event["item"].is_object() => {
                let index = event["output_index"]
                    .as_u64()
                    .unwrap_or(output.len() as u64);
                output.push((index, event["item"].clone()));
            }
            Some("response.completed" | "response.done") => return Ok(complete(event, output)),
            Some("error" | "response.failed" | "response.incomplete" | "response.cancelled") => {
                return Ok(None)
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

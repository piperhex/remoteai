use super::{batch, registry, CLOSED, POLL_WAIT};
use crate::web_server::{
    hosted_lounge, hosted_remote, hosted_terminal, respond_json, respond_text, WebRequestSecurity,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::io::Read;
use tauri::AppHandle;
use tiny_http::{Method, Request, StatusCode};

pub(crate) const PATH: &str = "/__codex_switch__/streams";
const MAX_REQUEST_BYTES: usize = 4 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
enum StreamRequest {
    Open {
        command: String,
        args: Value,
    },
    Poll {
        id: String,
        token: String,
        cursor: u64,
    },
    PollMany {
        streams: Vec<batch::Reader>,
    },
    Invoke {
        id: String,
        token: String,
        command: String,
        args: Value,
    },
    Close {
        id: String,
        token: String,
    },
}

pub(in crate::web_server) fn handle(
    app: AppHandle,
    mut request: Request,
    security: &WebRequestSecurity,
) {
    if let Err(status) = security.authorize(&request) {
        respond_text(request, status, CLOSED);
        return;
    }
    if request.method() != &Method::Post {
        respond_text(request, StatusCode(405), CLOSED);
        return;
    }
    let operation = match read_request(&mut request) {
        Ok(operation) => operation,
        Err(status) => {
            respond_text(request, status, CLOSED);
            return;
        }
    };
    let result = dispatch(app, operation);
    let body = match result {
        Ok(value) => json!({ "ok": true, "result": value }),
        Err(error) => json!({ "ok": false, "error": error }),
    };
    respond_json(request, StatusCode(200), &body);
}

fn read_request(request: &mut Request) -> Result<StreamRequest, StatusCode> {
    if !request.headers().iter().any(|header| {
        header.field.equiv("Content-Type") && header.value.as_str().starts_with("application/json")
    }) {
        return Err(StatusCode(415));
    }
    if request
        .body_length()
        .is_some_and(|bytes| bytes > MAX_REQUEST_BYTES)
    {
        return Err(StatusCode(413));
    }
    let mut body = Vec::new();
    request
        .as_reader()
        .take((MAX_REQUEST_BYTES + 1) as u64)
        .read_to_end(&mut body)
        .map_err(|_| StatusCode(400))?;
    if body.len() > MAX_REQUEST_BYTES {
        return Err(StatusCode(413));
    }
    serde_json::from_slice(&body).map_err(|_| StatusCode(400))
}

fn dispatch(app: AppHandle, request: StreamRequest) -> Result<Value, String> {
    match request {
        StreamRequest::Open { command, args } => open(app, &command, args),
        StreamRequest::Poll { id, token, cursor } => {
            let poll = registry::owned(&id, &token)?.poll(cursor, POLL_WAIT)?;
            serde_json::to_value(poll).map_err(|_| CLOSED.to_owned())
        }
        StreamRequest::PollMany { streams } => {
            serde_json::to_value(batch::poll(streams)?).map_err(|_| CLOSED.to_owned())
        }
        StreamRequest::Close { id, token } => {
            registry::owned(&id, &token)?;
            registry::remove(&id);
            Ok(Value::Null)
        }
        StreamRequest::Invoke {
            id,
            token,
            command,
            args,
        } => {
            let stream = registry::owned(&id, &token)?;
            let _operation = stream.operation()?;
            if hosted_terminal::supports_invoke(&command) {
                hosted_terminal::invoke(app, &command, args, &stream)
            } else if hosted_remote::supports_invoke(&command) {
                tauri::async_runtime::block_on(hosted_remote::invoke(app, &command, args, &stream))
            } else if hosted_lounge::supports_invoke(&command) {
                hosted_lounge::invoke(app, &command, args, &stream)
            } else {
                Err(CLOSED.to_owned())
            }
        }
    }
}

fn open(app: AppHandle, command: &str, args: Value) -> Result<Value, String> {
    let terminal = hosted_terminal::supports_open(command);
    let lounge = hosted_lounge::supports_open(command);
    if !terminal && !lounge && !hosted_remote::supports_open(command) {
        return Err(CLOSED.to_owned());
    }
    let (id, token, stream) = registry::create()?;
    let opened = if terminal {
        hosted_terminal::open(app, command, args, &stream)
    } else if lounge {
        hosted_lounge::open(app, command, args, &stream)
    } else {
        tauri::async_runtime::block_on(hosted_remote::open(app, command, args, &stream))
    };
    match opened {
        Ok(result) => Ok(json!({ "id": id, "token": token, "result": result })),
        Err(error) => {
            registry::remove(&id);
            Err(error)
        }
    }
}

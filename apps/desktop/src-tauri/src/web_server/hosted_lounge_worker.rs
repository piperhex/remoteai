use super::super::hosted_streams::HostedStream;
use super::{wire, Command, Endpoint, Open, UNAVAILABLE};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde_json::{json, Value};
use std::{
    io::ErrorKind,
    net::TcpStream,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Weak,
    },
    time::{Duration, Instant},
};
use tauri::{ipc::Channel, AppHandle};
use tungstenite::{stream::MaybeTlsStream, Error, Message, WebSocket};

#[cfg(test)]
#[path = "hosted_lounge_socket_tests.rs"]
mod socket_tests;

type Socket = WebSocket<MaybeTlsStream<TcpStream>>;
const IDENTITY_INTERVAL: Duration = Duration::from_secs(2);
const AUTH_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_BINARY_BYTES: usize = 5 + 128 + 20_000;

#[derive(Clone, Copy, PartialEq)]
enum Mode {
    Pending,
    Text,
    Images,
}

pub(super) struct Worker {
    pub app: AppHandle,
    pub request: Open,
    pub url: String,
    pub commands: mpsc::Receiver<Command>,
    pub cancelled: Arc<AtomicBool>,
    pub stream: Weak<HostedStream>,
}

pub(super) fn run(worker: Worker) -> Result<(), String> {
    if worker.cancelled.load(Ordering::Acquire) {
        return Ok(());
    }
    let mut socket = dial(&worker.url)?;
    if worker.cancelled.load(Ordering::Acquire) {
        return Ok(());
    }
    crate::cloud::hosted_lounge_base(&worker.app, &worker.request.identity)?;
    let channel = worker
        .stream
        .upgrade()
        .ok_or(UNAVAILABLE)?
        .channel::<Value>("lounge");
    channel
        .send(json!({ "type": "ready" }))
        .map_err(|_| UNAVAILABLE)?;
    let mut assembly = wire::Assembly::default();
    let mut checked = Instant::now();
    let started = Instant::now();
    let mut mode = Mode::Pending;
    while !worker.cancelled.load(Ordering::Acquire) {
        if assembly.expired() || mode == Mode::Pending && started.elapsed() >= AUTH_TIMEOUT {
            return Err(UNAVAILABLE.into());
        }
        if checked.elapsed() >= IDENTITY_INTERVAL {
            crate::cloud::hosted_lounge_base(&worker.app, &worker.request.identity)?;
            checked = Instant::now();
        }
        if let Ok((chunk, reply)) = worker.commands.try_recv() {
            let result = if chunk.binary && mode == Mode::Images {
                send_records(&mut socket, &assembly, chunk)
            } else {
                assembly.push(chunk).and_then(|data| {
                    if let Some(data) = data {
                        send(&worker, &mut socket, &data, &mut mode)?;
                    }
                    Ok(())
                })
            };
            let failed = result.is_err();
            if reply.send(result).is_err() {
                return Err(UNAVAILABLE.into());
            }
            if failed {
                return Err(UNAVAILABLE.into());
            }
        }
        if !read(&mut socket, &channel, &worker.stream, mode)? {
            break;
        }
    }
    // Dropping the socket terminates TCP/TLS without waiting for an unresponsive close handshake.
    Ok(())
}

fn send_records(
    socket: &mut Socket,
    assembly: &wire::Assembly,
    chunk: wire::Chunk,
) -> Result<(), String> {
    for bytes in assembly.records(chunk)? {
        socket
            .write(Message::Binary(bytes.into()))
            .map_err(|_| UNAVAILABLE)?;
    }
    socket.flush().map_err(|_| UNAVAILABLE.into())
}

fn send(worker: &Worker, socket: &mut Socket, data: &str, mode: &mut Mode) -> Result<(), String> {
    let mut frame = wire::outgoing(data, worker.request.endpoint)?;
    let auth = matches!(frame["type"].as_str(), Some("authenticate" | "renew-auth"));
    if *mode == Mode::Pending && frame["type"] != "authenticate" {
        return Err(UNAVAILABLE.into());
    }
    if auth {
        let ticket = crate::cloud::hosted_lounge_ticket(&worker.app, &worker.request.identity)?;
        let field = if worker.request.endpoint == Endpoint::Messages {
            "ticket"
        } else {
            "accessToken"
        };
        frame[field] = ticket.into();
    }
    socket
        .send(Message::Text(frame.to_string().into()))
        .map_err(|_| UNAVAILABLE)?;
    if *mode == Mode::Pending {
        *mode = if worker.request.endpoint == Endpoint::Transfers && frame["fileBulkV1"] == true {
            Mode::Images
        } else {
            Mode::Text
        };
    }
    Ok(())
}

fn read(
    socket: &mut Socket,
    channel: &Channel<Value>,
    stream: &Weak<HostedStream>,
    mode: Mode,
) -> Result<bool, String> {
    match socket.read() {
        Ok(Message::Text(text)) => {
            for (index, bytes) in text.as_bytes().chunks(wire::CHUNK_BYTES).enumerate() {
                let event = json!({ "type": "chunk", "offset": index * wire::CHUNK_BYTES,
                    "total": text.len(), "data": STANDARD.encode(bytes) });
                stream
                    .upgrade()
                    .ok_or(UNAVAILABLE)?
                    .wait_for_capacity(event.to_string().len(), AUTH_TIMEOUT)?;
                channel.send(event).map_err(|_| UNAVAILABLE)?;
            }
            Ok(true)
        }
        Ok(Message::Close(_)) => Ok(false),
        Ok(Message::Ping(_)) => {
            socket.flush().map_err(|_| UNAVAILABLE)?;
            Ok(true)
        }
        Ok(Message::Pong(_)) => Ok(true),
        Ok(Message::Binary(bytes)) if mode == Mode::Images && bytes.len() <= MAX_BINARY_BYTES => {
            if !bytes.starts_with(b"CSB1") && !bytes.starts_with(b"CSF1") {
                return Err(UNAVAILABLE.into());
            }
            let event = json!({ "type": "binary", "data": STANDARD.encode(bytes) });
            stream
                .upgrade()
                .ok_or(UNAVAILABLE)?
                .wait_for_capacity(event.to_string().len(), AUTH_TIMEOUT)?;
            channel.send(event).map_err(|_| UNAVAILABLE)?;
            Ok(true)
        }
        Ok(_) => Err(UNAVAILABLE.into()),
        Err(Error::Io(error))
            if matches!(error.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) =>
        {
            Ok(true)
        }
        Err(_) => Err(UNAVAILABLE.into()),
    }
}

fn dial(url: &str) -> Result<Socket, String> {
    let (mut socket, _) =
        crate::remote_websocket::connect_remote_websocket(url).map_err(|_| UNAVAILABLE)?;
    let tcp = match socket.get_mut() {
        MaybeTlsStream::Plain(stream) => stream,
        MaybeTlsStream::Rustls(stream) => &mut stream.sock,
        _ => return Err(UNAVAILABLE.into()),
    };
    tcp.set_read_timeout(Some(Duration::from_millis(20)))
        .map_err(|_| UNAVAILABLE)?;
    tcp.set_write_timeout(Some(Duration::from_secs(5)))
        .map_err(|_| UNAVAILABLE)?;
    socket.set_config(|config| {
        config.max_message_size = Some(wire::FRAME_BYTES);
        config.max_frame_size = Some(wire::FRAME_BYTES);
        config.max_write_buffer_size = 2 * wire::FRAME_BYTES;
        config.write_buffer_size = 0;
    });
    Ok(socket)
}

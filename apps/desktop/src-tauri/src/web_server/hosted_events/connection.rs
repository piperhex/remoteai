use super::subscription::{Channel, Request};
use crate::web_server::constant_time_equal;
use futures_util::{SinkExt, StreamExt};
use std::time::Duration;
use tauri::{AppHandle, Runtime};
use tokio::time::{timeout, Instant};
use tokio_tungstenite::WebSocketStream;
use tungstenite::{
    protocol::{frame::coding::CloseCode, CloseFrame},
    Message,
};

const AUTH_TIMEOUT: Duration = Duration::from_secs(8);
const WRITE_TIMEOUT: Duration = Duration::from_secs(10);
const HEARTBEAT: Duration = Duration::from_secs(20);
const IDLE_LIMIT: Duration = Duration::from_secs(70);
type Wire = WebSocketStream<tokio::net::TcpStream>;
pub(super) type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, thiserror::Error)]
pub(super) enum Error {
    #[error("Invalid hosted subscription")]
    Invalid,
    #[error("Hosted event channel is unavailable")]
    Unavailable,
    #[error("Hosted event access denied")]
    Unauthorized,
}

pub(super) async fn serve<R: Runtime>(app: AppHandle<R>, mut socket: Wire, expected: Option<&str>) {
    if let Err(error) = run(&app, &mut socket, expected).await {
        let code = match error {
            Error::Unauthorized => CloseCode::Library(4001),
            Error::Invalid => CloseCode::Policy,
            Error::Unavailable => CloseCode::Error,
        };
        // The peer may already be gone. Bound the best-effort close handshake.
        drop(
            timeout(
                WRITE_TIMEOUT,
                socket.close(Some(CloseFrame {
                    code,
                    reason: "".into(),
                })),
            )
            .await,
        );
    }
}

async fn run<R: Runtime>(
    app: &AppHandle<R>,
    socket: &mut Wire,
    expected: Option<&str>,
) -> Result<()> {
    let mut channel = subscribe(socket, expected).await?;
    let mut updates = channel.watch(app);
    // Establish the replay cursor before announcing readiness. A browser can start a device
    // subscription as soon as it sees ready and its first reading must not be skipped.
    let initial = channel.batch(app, true).await?;
    let mut owner = matches!(channel, Channel::Gui { .. })
        .then(|| crate::codex_gui::web::HostedConnection::register(app))
        .transpose()
        .map_err(|_| Error::Unavailable)?;
    let ready = match &owner {
        Some(owner) => serde_json::json!({"type":"ready","connectionId":owner.id}),
        None => serde_json::json!({"type":"ready"}),
    };
    send(socket, Message::Text(ready.to_string().into())).await?;
    let mut pending = deliver(socket, &channel, initial).await?;
    let mut heard = Instant::now();
    let mut heartbeat = tokio::time::interval_at(heard + HEARTBEAT, HEARTBEAT);
    loop {
        tokio::select! {
            private = async { owner.as_mut()?.next().await }, if owner.is_some() => {
                let frame = private.ok_or(Error::Unavailable)?;
                send(socket, Message::Text(frame.message.into())).await?;
                continue;
            }
            frame = socket.next() => {
                heard = Instant::now();
                let message = frame.ok_or(Error::Unavailable)?.map_err(|_| Error::Unavailable)?;
                match message {
                    Message::Close(_) => return Ok(()),
                    Message::Ping(_) => { socket.flush().await.map_err(|_| Error::Unavailable)?; continue; }
                    Message::Pong(_) => continue,
                    Message::Text(text) => channel.update(decode(&text, None)?)?,
                    _ => return Err(Error::Invalid),
                }
            }
            changed = updates.changed(), if !pending => {
                changed.map_err(|_| Error::Unavailable)?;
            }
            _ = heartbeat.tick() => {
                if heard.elapsed() >= IDLE_LIMIT {
                    return Err(Error::Unavailable);
                }
                send(socket, Message::Ping(Vec::new().into())).await?;
                // Touch idle stream leases locally. A non-empty batch needs an explicit ACK first.
                if pending || matches!(channel, Channel::Gui { .. }) { continue; }
            }
        }
        let batch = channel.batch(app, false).await?;
        pending = deliver(socket, &channel, batch).await?;
    }
}

async fn subscribe(socket: &mut Wire, expected: Option<&str>) -> Result<Channel> {
    let message = timeout(AUTH_TIMEOUT, socket.next())
        .await
        .map_err(|_| Error::Unauthorized)?
        .ok_or(Error::Unavailable)?
        .map_err(|_| Error::Invalid)?;
    let Message::Text(text) = message else {
        return Err(Error::Invalid);
    };
    decode(&text, expected)
}

fn decode(text: &str, expected: Option<&str>) -> Result<Channel> {
    let Request::Subscribe {
        access_key,
        channel,
    } = serde_json::from_str(text).map_err(|_| Error::Invalid)?;
    if let Some(expected) = expected {
        let actual = access_key.as_deref().ok_or(Error::Unauthorized)?;
        if expected.is_empty() || !constant_time_equal(expected, actual.trim()) {
            return Err(Error::Unauthorized);
        }
    }
    channel.validate()?;
    Ok(channel)
}

async fn deliver(socket: &mut Wire, channel: &Channel, batch: Option<String>) -> Result<bool> {
    let Some(data) = batch else {
        return Ok(false);
    };
    send(socket, Message::Text(data.into())).await?;
    Ok(matches!(channel, Channel::Streams { .. }))
}

async fn send(socket: &mut Wire, message: Message) -> Result<()> {
    timeout(WRITE_TIMEOUT, socket.send(message))
        .await
        .map_err(|_| Error::Unavailable)?
        .map_err(|_| Error::Unavailable)
}

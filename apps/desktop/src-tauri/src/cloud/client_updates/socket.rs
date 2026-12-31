use super::*;
use crate::remote_websocket::{backoff::ReconnectBackoff, connect_with_status, DialError};
use std::{io::ErrorKind, net::TcpStream, sync::mpsc::Receiver, time::Instant};
use tungstenite::{stream::MaybeTlsStream, Message, WebSocket};

const PATH: &str = "api/v1/client-updates";
const MAX_FRAME_BYTES: usize = 32 * 1024 * 1024;
const READY_TIMEOUT: Duration = Duration::from_secs(15);
const HEARTBEAT: Duration = Duration::from_secs(20);
const IDLE_TIMEOUT: Duration = Duration::from_secs(70);

type Socket = WebSocket<MaybeTlsStream<TcpStream>>;

#[derive(Debug, PartialEq)]
enum End {
    Unsupported,
    Reauthenticate,
    Disconnected,
    Stopped,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum Frame {
    Ready {
        topics: Vec<String>,
    },
    Snapshot {
        topic: String,
        data: Value,
    },
    Error {
        topic: Option<String>,
        code: Option<String>,
    },
    Ping,
    Pong,
}

pub(super) fn run<R: Runtime>(app: &AppHandle<R>, wake: Receiver<()>) {
    let state = app.state::<Updates>();
    let mut retry = ReconnectBackoff::new(1_000);
    while !state.stopping.load(Ordering::Acquire) {
        let Ok(mut session) = Session::capture(app) else {
            if wake.recv_timeout(retry.next()).is_ok() {
                retry.reset();
            }
            continue;
        };
        session.publish(app, "reset", Value::Null);
        if session.base.is_empty() {
            if wake.recv().is_err() {
                break;
            }
            continue;
        }
        let end = connect(app, &session, &mut retry, None);
        state.accounts_live.store(false, Ordering::Release);
        if session.generation.current(app) {
            match end {
                End::Unsupported => session.publish(app, "unavailable", Value::Null),
                End::Reauthenticate => session.refresh(app),
                _ => {}
            }
        }
        if wake.recv_timeout(retry.next()).is_ok() {
            retry.reset();
        }
    }
}

pub(super) fn monitor<R: Runtime>(
    app: &AppHandle<R>,
    mut session: Session,
    screen: screen::Screen,
) {
    let mut retry = ReconnectBackoff::new(1_000);
    while !screen.stop.is_cancelled() && session.active(app) {
        match connect(app, &session, &mut retry, Some(&screen)) {
            End::Unsupported => return screen.legacy(app, &mut session),
            End::Stopped => return,
            End::Reauthenticate => session.refresh(app),
            End::Disconnected => screen.error(app, &session, "unavailable"),
        }
        tauri::async_runtime::block_on(async {
            tokio::select! {
                _ = screen.stop.cancelled() => {}
                _ = tokio::time::sleep(retry.next()) => {}
            }
        });
    }
}

impl Session {
    fn refresh<R: Runtime>(&mut self, app: &AppHandle<R>) {
        if self.user.is_none() {
            return;
        }
        if let Ok(client) = api_client() {
            if refresh_cloud_token(app, &client, &mut self.settings, &mut self.credentials).is_err()
            {
                eprintln!("Could not renew the client update session");
            }
        }
    }

    fn topics(&self) -> Vec<&'static str> {
        let mut topics = payload::PUBLIC.to_vec();
        if self.user.is_some() {
            topics.extend_from_slice(payload::PRIVATE);
            if self.device_id().is_some() {
                topics.push("accounts");
            }
        }
        topics
    }

    fn subscribe(&self, screen: Option<&screen::Screen>) -> Value {
        if let Some(screen) = screen {
            return json!({"type":"subscribe","topics":["screen-power"],
                "deviceId":screen.device, "accessToken":self.credentials.access_token});
        }
        let mut request = json!({"type": "subscribe", "topics": self.topics()});
        if self.user.is_some() {
            request["accessToken"] = json!(self.credentials.access_token);
            if let Some(device) = self.device_id() {
                request["deviceId"] = json!(device);
            }
        }
        request
    }

    fn device_id(&self) -> Option<Uuid> {
        Uuid::parse_str(self.credentials.device_id.as_deref()?).ok()
    }

    fn active<R: Runtime>(&self, app: &AppHandle<R>) -> bool {
        !app.state::<Updates>().stopping.load(Ordering::Acquire) && self.generation.current(app)
    }
}

fn dial(base: &str) -> Result<Socket, End> {
    let url = device_websocket_url(base, PATH).map_err(|_| End::Disconnected)?;
    let (mut socket, _) = connect_with_status(&url).map_err(|error| match error {
        DialError::Http(status) if matches!(status.as_u16(), 404 | 405 | 501) => End::Unsupported,
        _ => End::Disconnected,
    })?;
    let stream = match socket.get_mut() {
        MaybeTlsStream::Plain(tcp) => tcp,
        MaybeTlsStream::Rustls(tls) => &mut tls.sock,
        _ => return Err(End::Disconnected),
    };
    stream
        .set_read_timeout(Some(Duration::from_millis(750)))
        .map_err(|_| End::Disconnected)?;
    socket.set_config(|config| {
        config.max_message_size = Some(MAX_FRAME_BYTES);
        config.max_frame_size = Some(MAX_FRAME_BYTES);
    });
    Ok(socket)
}

fn connect<R: Runtime>(
    app: &AppHandle<R>,
    session: &Session,
    retry: &mut ReconnectBackoff,
    screen: Option<&screen::Screen>,
) -> End {
    let mut socket = match dial(&session.base) {
        Ok(socket) => socket,
        Err(end) => return end,
    };
    if !session.active(app) || screen.is_some_and(|target| target.stop.is_cancelled()) {
        return End::Stopped;
    }
    if send(&mut socket, session.subscribe(screen)).is_err() {
        return End::Disconnected;
    }
    let mut connection = Connection {
        socket,
        session,
        screen,
        retry,
        ready: false,
        accepted: HashSet::new(),
        heard: Instant::now(),
        ping: Instant::now(),
    };
    while session.active(app) && !screen.is_some_and(|target| target.stop.is_cancelled()) {
        if let Err(end) = connection.step(app) {
            return end;
        }
    }
    End::Stopped
}

fn send(socket: &mut Socket, value: Value) -> Result<(), End> {
    socket
        .send(Message::Text(value.to_string().into()))
        .map_err(|_| End::Disconnected)
}

struct Connection<'a> {
    socket: Socket,
    session: &'a Session,
    screen: Option<&'a screen::Screen>,
    retry: &'a mut ReconnectBackoff,
    ready: bool,
    accepted: HashSet<String>,
    heard: Instant,
    ping: Instant,
}

impl Connection<'_> {
    fn step<R: Runtime>(&mut self, app: &AppHandle<R>) -> Result<(), End> {
        if self.heard.elapsed() > IDLE_TIMEOUT
            || (!self.ready && self.ping.elapsed() > READY_TIMEOUT)
        {
            return Err(End::Disconnected);
        }
        if self.ping.elapsed() > HEARTBEAT {
            send(&mut self.socket, json!({"type": "ping"}))?;
            self.ping = Instant::now();
        }
        let message = match self.socket.read() {
            Ok(message) => message,
            Err(tungstenite::Error::Io(error))
                if matches!(error.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) =>
            {
                return Ok(());
            }
            Err(_) => return Err(End::Disconnected),
        };
        self.heard = Instant::now();
        match message {
            Message::Text(text) => {
                let frame = serde_json::from_str(&text).map_err(|_| End::Disconnected)?;
                self.handle(app, frame)
            }
            Message::Close(Some(close)) if u16::from(close.code) == 4001 => {
                Err(End::Reauthenticate)
            }
            Message::Ping(_) => self.socket.flush().map_err(|_| End::Disconnected),
            Message::Pong(_) => Ok(()),
            _ => Err(End::Disconnected),
        }
    }

    fn handle<R: Runtime>(&mut self, app: &AppHandle<R>, frame: Frame) -> Result<(), End> {
        match frame {
            Frame::Ping => return send(&mut self.socket, json!({"type":"pong"})),
            Frame::Pong => return Ok(()),
            _ => {}
        }
        if let Some(screen) = self.screen {
            return self.screen_frame(app, screen, frame);
        }
        match frame {
            Frame::Ready { topics } if !self.ready => {
                let requested = self.session.topics();
                self.accepted = topics
                    .into_iter()
                    .filter(|topic| requested.contains(&topic.as_str()))
                    .collect();
                self.ready = true;
                self.retry.reset();
                if !self.accepted.contains("devices") {
                    self.session.empty_devices(app);
                }
                self.session.commit(app, |state| {
                    // Keep the legacy credential-change handler until the first valid snapshot.
                    state.accounts_live.store(false, Ordering::Release);
                    if let Ok(mut cache) = state.cache.lock() {
                        cache.snapshots.remove("unavailable");
                    }
                });
            }
            Frame::Snapshot { topic, data } if self.accepted.contains(&topic) => {
                let snapshot = if topic == "accounts" {
                    account_auth_sync::Snapshot::capture(&self.session.credentials)
                } else {
                    None
                };
                if self.session.apply(app, &topic, data).is_err() {
                    eprintln!("Discarding an invalid client update");
                    if topic == "accounts" {
                        app.state::<Updates>()
                            .accounts_live
                            .store(false, Ordering::Release);
                    }
                } else if let Some(snapshot) = snapshot {
                    self.session.commit(app, |state| {
                        state.accounts_live.store(true, Ordering::Release);
                        snapshot.applied();
                    });
                }
            }
            Frame::Error { topic, code } => {
                if self.ready
                    && self.session.user.is_some()
                    && topic.as_deref() == Some("port-mappings")
                    && code.as_deref() == Some("unknown_topic")
                    && !self.accepted.contains("port-mappings")
                {
                    self.session.publish(app, "port-mappings", Value::Null);
                }
                if topic.as_deref() == Some("devices") {
                    self.session.empty_devices(app);
                }
                if topic.as_deref() == Some("accounts") {
                    app.state::<Updates>()
                        .accounts_live
                        .store(false, Ordering::Release);
                }
            }
            _ => return Err(End::Disconnected),
        }
        Ok(())
    }

    fn screen_frame<R: Runtime>(
        &mut self,
        app: &AppHandle<R>,
        screen: &screen::Screen,
        frame: Frame,
    ) -> Result<(), End> {
        match frame {
            Frame::Ready { topics } if !self.ready => {
                // A denied topic also arrives as an empty ready list. Wait for the typed
                // error before attempting a legacy read so permission errors stay final.
                self.accepted = topics.into_iter().collect();
                self.ready = true;
                self.retry.reset();
            }
            Frame::Snapshot { topic, data }
                if self.accepted.contains(&topic) && topic == "screen-power" =>
            {
                screen.receive(app, self.session, &data);
            }
            Frame::Error { code, .. } if code.as_deref() == Some("unknown_topic") => {
                return Err(End::Unsupported)
            }
            Frame::Error { code, .. } => {
                screen.error(app, self.session, code.as_deref().unwrap_or_default());
            }
            _ => return Err(End::Disconnected),
        }
        Ok(())
    }
}

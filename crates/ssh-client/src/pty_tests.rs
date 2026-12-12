//! Encrypted SSH loopback tests verify PTY acknowledgement and exact interactive input delivery.
use crate::{Client, Command, Connect, Endpoint, Error, Event, Info, Size};
use russh::{
    keys::{
        ssh_key::{private::Ed25519Keypair, LineEnding},
        HashAlg, PrivateKey,
    },
    server, Channel, ChannelId, Pty,
};
use std::{sync::Arc, time::Duration};
use tokio::{
    net::TcpListener,
    sync::{mpsc, Mutex},
};

const DROP_TRANSPORT: &[u8] = b"drop transport";
const PASSWORD: &str = "fixture-password";

fn client_key() -> PrivateKey {
    PrivateKey::from(Ed25519Keypair::from_seed(&[62; 32]))
}

#[derive(Default)]
struct Observed {
    passwords: usize,
    public_keys: usize,
    starts: Vec<Vec<u8>>,
    input: Vec<u8>,
    sizes: Vec<(u32, u32)>,
}
struct Server {
    observed: Arc<Mutex<Observed>>,
    channels: Vec<Channel<server::Msg>>,
    reject_pty: bool,
}

impl server::Handler for Server {
    type Error = russh::Error;

    async fn auth_password(
        &mut self,
        username: &str,
        password: &str,
    ) -> Result<server::Auth, Self::Error> {
        self.observed.lock().await.passwords += 1;
        if username != "fixture" || password != PASSWORD {
            return Ok(server::Auth::reject());
        }
        Ok(server::Auth::Accept)
    }
    async fn auth_publickey(
        &mut self,
        username: &str,
        key: server::VerifiedPublicKey<'_>,
    ) -> Result<server::Auth, Self::Error> {
        self.observed.lock().await.public_keys += 1;
        if username != "fixture" || key.public_key != client_key().public_key() {
            return Ok(server::Auth::reject());
        }
        Ok(server::Auth::Accept)
    }
    async fn channel_open_session(
        &mut self,
        channel: Channel<server::Msg>,
        reply: server::ChannelOpenHandle,
        _: &mut server::Session,
    ) -> Result<(), Self::Error> {
        self.channels.push(channel);
        reply.accept().await;
        Ok(())
    }
    async fn pty_request(
        &mut self,
        channel: ChannelId,
        term: &str,
        cols: u32,
        rows: u32,
        _: u32,
        _: u32,
        _: &[(Pty, u32)],
        session: &mut server::Session,
    ) -> Result<(), Self::Error> {
        assert_eq!(term, "xterm-256color");
        self.observed.lock().await.sizes.push((cols, rows));
        if self.reject_pty {
            session.channel_failure(channel)
        } else {
            session.channel_success(channel)
        }
    }
    async fn shell_request(
        &mut self,
        channel: ChannelId,
        session: &mut server::Session,
    ) -> Result<(), Self::Error> {
        self.observed.lock().await.starts.push(b"shell".to_vec());
        session.channel_success(channel)?;
        session.data(channel, b"shell ready\r\n".to_vec())
    }
    async fn exec_request(
        &mut self,
        channel: ChannelId,
        command: &[u8],
        session: &mut server::Session,
    ) -> Result<(), Self::Error> {
        self.observed.lock().await.starts.push(command.to_vec());
        session.channel_success(channel)?;
        session.data(channel, b"Password: ".to_vec())
    }
    async fn data(
        &mut self,
        channel: ChannelId,
        data: &[u8],
        session: &mut server::Session,
    ) -> Result<(), Self::Error> {
        if data == DROP_TRANSPORT {
            // End the transport without a channel close or exit status.
            return Err(russh::Error::Disconnect);
        }
        self.observed.lock().await.input.extend_from_slice(data);
        if data == [3] {
            session.exit_status_request(channel, 130)?;
            session.eof(channel)?;
            return session.close(channel);
        }
        session.data(channel, data.to_vec())
    }
    async fn window_change_request(
        &mut self,
        channel: ChannelId,
        cols: u32,
        rows: u32,
        _: u32,
        _: u32,
        session: &mut server::Session,
    ) -> Result<(), Self::Error> {
        self.observed.lock().await.sizes.push((cols, rows));
        session.data(channel, b"resized".to_vec())
    }
    async fn channel_close(
        &mut self,
        channel: ChannelId,
        session: &mut server::Session,
    ) -> Result<(), Self::Error> {
        session.close(channel)
    }
}

struct Fixture {
    client: Arc<Client>,
    info: crate::Result<Info>,
    output: mpsc::UnboundedReceiver<Event>,
    observed: Arc<Mutex<Observed>>,
}

struct TestServer {
    endpoint: Endpoint,
    fingerprint: String,
    observed: Arc<Mutex<Observed>>,
}

impl TestServer {
    fn request(&self) -> Connect {
        Connect {
            endpoint: self.endpoint.clone(),
            username: "fixture".into(),
            fingerprint: self.fingerprint.clone(),
            password: Some(PASSWORD.into()),
            private_key: None,
            passphrase: None,
            size: Size {
                cols: 100,
                rows: 30,
            },
            x11: None,
        }
    }
}

async fn test_server(reject_pty: bool) -> TestServer {
    let key = PrivateKey::from(Ed25519Keypair::from_seed(&[61; 32]));
    let fingerprint = key.public_key().fingerprint(HashAlg::Sha256).to_string();
    let config = Arc::new(server::Config {
        keys: vec![key],
        ..Default::default()
    });
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let observed = Arc::new(Mutex::new(Observed::default()));
    let server = TestServer {
        endpoint: Endpoint {
            host: "127.0.0.1".into(),
            port,
        },
        fingerprint,
        observed: Arc::clone(&observed),
    };
    tokio::spawn(async move {
        while let Ok((socket, _)) = listener.accept().await {
            let handler = Server {
                observed: Arc::clone(&observed),
                channels: Vec::new(),
                reject_pty,
            };
            if let Ok(session) = server::run_stream(Arc::clone(&config), socket, handler).await {
                // A failed handshake or interrupted connection must not stop the listener.
                let _result = session.await;
            }
        }
    });
    server
}

async fn fixture(command: Option<&str>, reject_pty: bool) -> Fixture {
    let server = test_server(reject_pty).await;
    let client = Arc::new(Client::default());
    let (send, output) = mpsc::unbounded_channel();
    let info = client
        .open_pty(
            server.request(),
            command.map(str::to_owned),
            Arc::new(move |event| send.send(event).is_ok()),
        )
        .await;
    Fixture {
        client,
        info,
        output,
        observed: server.observed,
    }
}

async fn event(output: &mut mpsc::UnboundedReceiver<Event>) -> Event {
    tokio::time::timeout(Duration::from_secs(3), output.recv())
        .await
        .unwrap()
        .unwrap()
}

#[tokio::test]
async fn interactive_command_receives_pty_input_resize_and_interrupt_without_replay() {
    let mut fixture = fixture(Some("sudo fixture-script"), false).await;
    let id = fixture.info.as_ref().unwrap().id.clone();
    assert!(
        matches!(event(&mut fixture.output).await, Event::Output { data } if data == b"Password: ")
    );
    assert!(
        tokio::time::timeout(Duration::from_millis(20), fixture.output.recv())
            .await
            .is_err()
    );
    fixture
        .client
        .command(Command::WriteBinary {
            id: id.clone(),
            data: b"saved-password\r".to_vec(),
        })
        .await
        .unwrap();
    assert!(
        matches!(event(&mut fixture.output).await, Event::Output { data } if data == b"saved-password\r")
    );
    fixture
        .client
        .command(Command::Resize {
            id: id.clone(),
            size: Size {
                cols: 140,
                rows: 40,
            },
        })
        .await
        .unwrap();
    assert!(
        matches!(event(&mut fixture.output).await, Event::Output { data } if data == b"resized")
    );
    fixture
        .client
        .command(Command::WriteBinary { id, data: vec![3] })
        .await
        .unwrap();
    assert!(matches!(
        event(&mut fixture.output).await,
        Event::Exit { code: Some(130) }
    ));
    let observed = fixture.observed.lock().await;
    assert_eq!(observed.starts, [b"sudo fixture-script".to_vec()]);
    assert_eq!(observed.input, b"saved-password\r\x03");
    assert_eq!(observed.sizes, [(100, 30), (140, 40)]);
}

#[tokio::test]
async fn persistent_shell_closes_explicitly_and_pty_rejection_never_starts_a_script() {
    let mut shell = fixture(None, false).await;
    let id = shell.info.as_ref().unwrap().id.clone();
    assert!(
        matches!(event(&mut shell.output).await, Event::Output { data } if data == b"shell ready\r\n")
    );
    shell.client.command(Command::Close { id }).await.unwrap();
    assert!(matches!(event(&mut shell.output).await, Event::Exit { .. }));
    assert_eq!(shell.observed.lock().await.starts, [b"shell".to_vec()]);
    let rejected = fixture(Some("must not start"), true).await;
    assert!(matches!(rejected.info, Err(Error::Connection)));
    assert!(rejected.observed.lock().await.starts.is_empty());
}

#[tokio::test]
async fn probe_and_rejected_host_key_never_send_credentials() {
    let server = test_server(false).await;
    let client = Arc::new(Client::default());
    let fingerprint = crate::probe(server.endpoint.clone()).await.unwrap();
    assert_eq!(fingerprint, server.fingerprint);
    let mut changed = server.request();
    changed.fingerprint = "SHA256:changed".into();
    assert!(matches!(
        client.open_pty(changed, None, Arc::new(|_| true)).await,
        Err(Error::HostKey)
    ));
    // The listener serves one connection at a time. This attempt also drains earlier handshakes.
    let mut stale = server.request();
    stale.password = Some("stale-password".into());
    assert!(matches!(
        client.open_pty(stale, None, Arc::new(|_| true)).await,
        Err(Error::Authentication)
    ));
    let observed = server.observed.lock().await;
    assert_eq!(observed.passwords, 1);
    assert!(observed.starts.is_empty());
}

async fn open_shell(
    client: &Arc<Client>,
    request: Connect,
) -> (String, mpsc::UnboundedReceiver<Event>) {
    let (send, mut output) = mpsc::unbounded_channel();
    let info = client
        .open_pty(
            request,
            None,
            Arc::new(move |event| send.send(event).is_ok()),
        )
        .await
        .unwrap();
    assert!(
        matches!(event(&mut output).await, Event::Output { data } if data == b"shell ready\r\n")
    );
    (info.id, output)
}

fn write(id: &str, data: &[u8]) -> Command {
    Command::WriteBinary {
        id: id.to_owned(),
        data: data.to_vec(),
    }
}

#[tokio::test]
async fn transport_loss_closes_old_session_and_allows_key_authenticated_reconnect() {
    let server = test_server(false).await;
    let client = Arc::new(Client::default());
    let (old_id, mut old_output) = open_shell(&client, server.request()).await;
    client
        .command(write(&old_id, DROP_TRANSPORT))
        .await
        .unwrap();
    assert!(matches!(
        event(&mut old_output).await,
        Event::Exit { code: None }
    ));

    let mut reconnect = server.request();
    reconnect.password = None;
    reconnect.private_key = Some(client_key().to_openssh(LineEnding::LF).unwrap().to_string());
    let (id, mut output) = open_shell(&client, reconnect).await;
    assert_ne!(old_id, id);
    assert!(matches!(
        client.command(write(&old_id, b"stale input")).await,
        Err(Error::Closed)
    ));

    let payload = vec![0xab; crate::MAX_INPUT_BYTES];
    client.command(write(&id, &payload)).await.unwrap();
    let mut echoed = Vec::new();
    while echoed.len() < payload.len() {
        let Event::Output { data } = event(&mut output).await else {
            panic!("session closed before the complete write arrived");
        };
        echoed.extend(data);
    }
    assert_eq!(echoed, payload);
    client.command(Command::Close { id }).await.unwrap();
    assert!(matches!(event(&mut output).await, Event::Exit { .. }));
    let observed = server.observed.lock().await;
    assert_eq!((observed.passwords, observed.public_keys), (1, 1));
    assert_eq!(observed.input, payload);
}

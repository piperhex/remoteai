use super::{
    authority::Address,
    service::{Event, Group, SocketCommand, MAX_SOCKETS},
    Error, Result,
};
use std::{
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    sync::Arc,
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{lookup_host, TcpListener, TcpSocket, TcpStream, UdpSocket},
    sync::{mpsc, watch},
};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(8);
const READ_BYTES: usize = 32 * 1024;

fn wildcard(ipv6: bool) -> IpAddr {
    if ipv6 {
        Ipv6Addr::UNSPECIFIED.into()
    } else {
        Ipv4Addr::UNSPECIFIED.into()
    }
}

pub(super) fn socket(ip: IpAddr, port: u16) -> Result<TcpSocket> {
    let socket = if ip.is_ipv6() {
        TcpSocket::new_v6()?
    } else {
        TcpSocket::new_v4()?
    };
    socket.set_reuseaddr(true)?;
    // Unix rejects sharing an active listener with SO_REUSEADDR alone; Windows does not expose SO_REUSEPORT.
    #[cfg(unix)]
    socket.set_reuseport(true)?;
    socket.bind(SocketAddr::new(ip, port))?;
    Ok(socket)
}

// A hidden adapter may still carry an allowed mapping. Peer admission is checked separately.
fn bind_listeners(sources: Option<&[IpAddr]>, ipv6: bool) -> Result<(u16, Vec<TcpListener>)> {
    let mut port = 0;
    let mut listeners = Vec::new();
    let default = [wildcard(ipv6)];
    let ips = sources
        .unwrap_or(&default)
        .iter()
        .filter(|ip| ip.is_ipv6() == ipv6);
    for ip in ips {
        // A disappearing adapter must not prevent the others from listening.
        let Ok(listener) = socket(*ip, port).and_then(|socket| Ok(socket.listen(8)?)) else {
            continue;
        };
        port = listener.local_addr()?.port();
        listeners.push(listener);
    }
    if listeners.is_empty() {
        return Err(Error::Denied);
    }
    Ok((port, listeners))
}

pub(super) async fn listen(group: Arc<Group>, ipv6: bool) -> Result<u16> {
    let mut listeners = group.listeners.lock().await;
    if let Some(listener) = listeners.get(&ipv6) {
        return Ok(listener.port);
    }
    let (port, bound) = bind_listeners(group.sources.bind.as_deref(), ipv6)?;
    let (stop, stopped) = watch::channel(false);
    let policy = super::discovery::Listener::new(port, stop);
    listeners.insert(ipv6, policy.clone());
    drop(listeners);
    for listener in bound {
        tokio::spawn(accept(
            group.clone(),
            listener,
            stopped.clone(),
            policy.clone(),
        ));
    }
    Ok(port)
}

async fn accept(
    group: Arc<Group>,
    listener: TcpListener,
    mut stopped: watch::Receiver<bool>,
    policy: super::discovery::Listener,
) {
    loop {
        let accepted = tokio::select! {
            _ = group.stopped() => break,
            _ = stopped.changed() => break,
            accepted = listener.accept() => accepted,
        };
        let Ok((stream, remote)) = accepted else {
            break;
        };
        let Ok(local) = stream.local_addr() else {
            continue;
        };
        if policy
            .peer_sources(&group.sources, remote.ip())
            .is_some_and(|ips| !ips.contains(&local.ip().to_canonical()))
        {
            continue;
        }
        // Unauthenticated inbound sockets have bounded slots and a five-second protocol handshake above IPC.
        if let Err(error) = attach(group.clone(), stream, true).await {
            eprintln!("TCP peer admission: {error}");
        }
    }
}

pub(super) async fn unlisten(group: &Group, ipv6: bool) {
    if let Some(listener) = group.listeners.lock().await.remove(&ipv6) {
        listener.stop.send_replace(true);
    }
}

pub(super) async fn connect(group: Arc<Group>, address: Address, ipv6: bool) -> Result<String> {
    // Subscribe while the listener is still in the map. Discovery can end while
    // we wait for a slot, resolve the address or attempt the TCP handshake.
    let (listener, mut unlistened) = group
        .listeners
        .lock()
        .await
        .get(&ipv6)
        .map(|listener| (listener.clone(), listener.stop.subscribe()))
        .ok_or(Error::Closed)?;
    let sources = listener.outbound_sources(&group, &address, ipv6).await?;
    let port = listener.port;
    let (id, receiver) = reserve(&group).await?;
    let connected = tokio::select! {
        biased;
        _ = unlistened.changed() => Err(Error::Closed),
        _ = group.stopped() => Err(Error::Closed),
        result = tokio::time::timeout(CONNECT_TIMEOUT, dial(address, ipv6, port, sources.as_deref())) =>
            result.map_err(|_| Error::Closed).and_then(|result| result),
    };
    match connected {
        Ok(stream) => {
            if let Err(error) = start(group.clone(), stream, (id.clone(), receiver), false) {
                group.sockets.lock().await.remove(&id);
                return Err(error);
            }
            Ok(id)
        }
        Err(error) => {
            group.sockets.lock().await.remove(&id);
            Err(error)
        }
    }
}

async fn dial(
    address: Address,
    ipv6: bool,
    port: u16,
    sources: Option<&[IpAddr]>,
) -> Result<TcpStream> {
    let remote = lookup_host((address.host.as_str(), address.port))
        .await?
        .find(|candidate| candidate.is_ipv6() == ipv6)
        .ok_or(Error::Invalid)?;
    let source = match sources {
        Some(ips) => select_source(remote, ips).await?,
        None => wildcard(ipv6),
    };
    Ok(socket(source, port)?.connect(remote).await?)
}

async fn select_source(remote: SocketAddr, allowed: &[IpAddr]) -> Result<IpAddr> {
    // Query the OS route without sending a packet. A forbidden default route must
    // never turn into an unrestricted TCP connect, including for STUN discovery.
    let route = async {
        let socket = UdpSocket::bind((wildcard(remote.is_ipv6()), 0))
            .await
            .ok()?;
        socket.connect(remote).await.ok()?;
        Some(socket.local_addr().ok()?.ip())
    }
    .await;
    route
        .filter(|ip| allowed.contains(ip))
        .or_else(|| {
            allowed
                .iter()
                .copied()
                .find(|ip| ip.is_ipv6() == remote.is_ipv6())
        })
        .ok_or(Error::Denied)
}

async fn reserve(group: &Group) -> Result<(String, mpsc::Receiver<SocketCommand>)> {
    let mut sockets = group.sockets.lock().await;
    if sockets.len() >= MAX_SOCKETS {
        return Err(Error::Closed);
    }
    let id = uuid::Uuid::new_v4().to_string();
    let (sender, receiver) = mpsc::channel(4);
    sockets.insert(id.clone(), sender);
    Ok((id, receiver))
}

async fn attach(group: Arc<Group>, stream: TcpStream, incoming: bool) -> Result<()> {
    let (id, receiver) = reserve(&group).await?;
    if let Err(error) = start(group.clone(), stream, (id.clone(), receiver), incoming) {
        group.sockets.lock().await.remove(&id);
        return Err(error);
    }
    Ok(())
}

fn start(
    group: Arc<Group>,
    stream: TcpStream,
    delivery: (String, mpsc::Receiver<SocketCommand>),
    incoming: bool,
) -> Result<()> {
    let (id, receiver) = delivery;
    stream.set_nodelay(true)?;
    let local = stream.local_addr()?;
    if group
        .sources
        .bind
        .as_ref()
        .is_some_and(|ips| !ips.contains(&local.ip().to_canonical()))
    {
        return Err(Error::Denied);
    }
    group.emit(Event::Open {
        socket_id: id.clone(),
        local_address: local.ip().to_string(),
        local_port: local.port(),
        incoming,
    })?;
    tokio::spawn(async move {
        let result = pump(&group, &id, stream, receiver).await;
        group.sockets.lock().await.remove(&id);
        if let Err(error) = result {
            eprintln!("TCP peer closed: {error}");
        }
        if group.emit(Event::Closed { socket_id: id }).is_err() {
            group.cancel.send_replace(true);
        }
    });
    Ok(())
}

async fn pump(
    group: &Group,
    id: &str,
    stream: TcpStream,
    mut commands: mpsc::Receiver<SocketCommand>,
) -> Result<()> {
    let (mut reader, mut writer) = stream.into_split();
    let mut buffer = vec![0; READ_BYTES];
    let mut pending = false;
    let mut read_deadline = tokio::time::Instant::now() + CONNECT_TIMEOUT;
    loop {
        tokio::select! {
            _ = group.stopped() => return Ok(()),
            _ = tokio::time::sleep_until(read_deadline), if pending => return Err(Error::Closed),
            command = commands.recv() => match command {
                Some(SocketCommand::Write(data, written)) => {
                    tokio::time::timeout(CONNECT_TIMEOUT, writer.write_all(&data)).await
                        .map_err(|_| Error::Closed)??;
                    // A dropped receiver means the frontend already canceled the write.
                    if written.send(()).is_err() { return Ok(()); }
                },
                Some(SocketCommand::Ack) => pending = false,
                Some(SocketCommand::Close) | None => return Ok(()),
            },
            read = reader.read(&mut buffer), if !pending => {
                let length = read?;
                if length == 0 { return Ok(()); }
                group.emit(Event::Data { socket_id: id.into(), data: buffer[..length].to_vec() })?;
                pending = true;
                read_deadline = tokio::time::Instant::now() + CONNECT_TIMEOUT;
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn restricted_listeners_and_outbound_dials_use_only_allowed_sources() {
        verify_restricted_source(Ipv4Addr::LOCALHOST.into()).await;
        if TcpListener::bind("[::1]:0").await.is_ok() {
            verify_restricted_source(Ipv6Addr::LOCALHOST.into()).await;
        }
    }

    async fn verify_restricted_source(ip: IpAddr) {
        let ipv6 = ip.is_ipv6();
        let allowed = [ip];
        assert!(bind_listeners(Some(&allowed), !ipv6).is_err());
        assert!(bind_listeners(Some(&[]), ipv6).is_err());
        let (port, listeners) = bind_listeners(Some(&allowed), ipv6).unwrap();
        assert_eq!(
            listeners[0].local_addr().unwrap(),
            SocketAddr::new(ip, port)
        );
        let server = TcpListener::bind((ip, 0)).await.unwrap();
        let target = Address {
            host: ip.to_string(),
            port: server.local_addr().unwrap().port(),
        };
        assert!(dial(target.clone(), ipv6, port, Some(&[])).await.is_err());
        assert!(dial(target.clone(), !ipv6, port, Some(&allowed))
            .await
            .is_err());
        let stream = dial(target, ipv6, port, Some(&allowed)).await.unwrap();
        assert_eq!(stream.local_addr().unwrap(), SocketAddr::new(ip, port));
        let (_, observed) = server.accept().await.unwrap();
        assert_eq!(observed, SocketAddr::new(ip, port));
    }

    #[tokio::test]
    async fn discovery_and_peer_dials_reuse_the_listening_port() {
        let rendezvous = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let peer = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let listener = socket(wildcard(false), 0).unwrap().listen(8).unwrap();
        let local_port = listener.local_addr().unwrap().port();
        let destination = |listener: &TcpListener| Address {
            host: "127.0.0.1".into(),
            port: listener.local_addr().unwrap().port(),
        };
        let discovery = dial(destination(&rendezvous), false, local_port, None)
            .await
            .unwrap();
        let (_, observed) = rendezvous.accept().await.unwrap();
        assert_eq!(observed.port(), local_port);
        let mut outgoing = dial(destination(&peer), false, local_port, None)
            .await
            .unwrap();
        let (mut incoming, observed) = peer.accept().await.unwrap();
        assert_eq!(observed.port(), local_port);
        outgoing.write_all(b"punch").await.unwrap();
        let mut bytes = [0; 5];
        incoming.read_exact(&mut bytes).await.unwrap();
        assert_eq!(&bytes, b"punch");
        drop(discovery);
    }
}

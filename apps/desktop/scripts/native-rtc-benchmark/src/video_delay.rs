//! Optional impairment on the host's connection to the isolated UDP TURN listener.
//! One loopback client, one fixed destination and a bounded FIFO in each direction.
use super::IceServer;
use std::{
    collections::VecDeque,
    net::{Ipv4Addr, SocketAddr},
    time::Duration,
};
use tokio::{net::UdpSocket, task::JoinHandle, time::Instant};

const TURN: &str = "turn:127.0.0.1:33479?transport=udp";
const DELAY: Duration = Duration::from_millis(42);
const MAX_PACKETS: usize = 1024;
const UPLOAD_BPS: u64 = 4_000_000;
const BUFFER: Duration = Duration::from_millis(600);
const DROP_EVERY: usize = 80;

enum Path {
    Delayed,
    Loss,
    Limited,
}

type Queue = VecDeque<(Instant, SocketAddr, Vec<u8>)>;

struct Link {
    path: Path,
    next_upload: Instant,
    large_packets: usize,
    dropped: usize,
}

impl Link {
    fn delivery(&mut self, now: Instant, size: usize) -> Option<Instant> {
        if matches!(self.path, Path::Limited) {
            let wire = Duration::from_micros(size as u64 * 8_000_000 / UPLOAD_BPS);
            let next = self.next_upload.max(now) + wire;
            if next > now + BUFFER {
                self.dropped += 1;
                return None;
            }
            self.next_upload = next;
            return Some(next + DELAY);
        }
        // Only perturb large datagrams, keeping small TURN setup and control packets intact.
        if matches!(self.path, Path::Loss) && size >= 900 {
            self.large_packets += 1;
            if self.large_packets.is_multiple_of(DROP_EVERY) {
                self.dropped += 1;
                return None;
            }
        }
        Some(now + DELAY)
    }
}

impl Drop for Link {
    fn drop(&mut self) {
        println!("LINK large={} dropped={}", self.large_packets, self.dropped);
    }
}

pub(super) async fn install(servers: &mut [IceServer]) -> Option<JoinHandle<()>> {
    let path = match std::env::var("RTC_DELAY_TEST").as_deref() {
        Ok("delayed") => Path::Delayed,
        Ok("loss") => Path::Loss,
        Ok("limited") => Path::Limited,
        _ => return None,
    };
    assert_eq!(servers.len(), 1);
    assert_eq!(servers[0].urls, [TURN]);
    let socket = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    servers[0].urls[0] = format!("turn:{}?transport=udp", socket.local_addr().unwrap());
    let link = Link {
        path,
        next_upload: Instant::now(),
        large_packets: 0,
        dropped: 0,
    };
    Some(tokio::spawn(forward(socket, link)))
}

fn enqueue(queue: &mut Queue, at: Instant, to: SocketAddr, data: &[u8]) {
    assert!(queue.len() < MAX_PACKETS, "loopback delay buffer overflow");
    queue.push_back((at, to, data.to_vec()));
}

async fn forward(socket: UdpSocket, mut link: Link) {
    let turn = SocketAddr::from((Ipv4Addr::LOCALHOST, 33479));
    let mut client = None;
    let mut upload = Queue::new();
    let mut download = Queue::new();
    let mut buffer = [0; 2048];
    loop {
        let queue = match (upload.front(), download.front()) {
            (Some(a), Some(b)) if a.0 <= b.0 => &mut upload,
            (_, Some(_)) => &mut download,
            _ => &mut upload,
        };
        let wake = queue.front().map_or_else(Instant::now, |first| first.0);
        tokio::select! {
            biased;
            _ = tokio::time::sleep_until(wake), if !queue.is_empty() => {
                let (_, to, data) = queue.pop_front().unwrap();
                socket.send_to(&data, to).await.unwrap();
            }
            result = socket.recv_from(&mut buffer) => {
                let (n, from) = result.unwrap();
                if !from.ip().is_loopback() || n == buffer.len() { continue; }
                if from == turn {
                    let Some(to) = client else { continue; };
                    enqueue(&mut download, Instant::now() + DELAY, to, &buffer[..n]);
                } else if *client.get_or_insert(from) == from {
                    if let Some(at) = link.delivery(Instant::now(), n) {
                        enqueue(&mut upload, at, turn, &buffer[..n]);
                    }
                }
            }
        }
    }
}

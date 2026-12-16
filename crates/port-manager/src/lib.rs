//! Local TCP and UDP ownership. No network probes or arbitrary process commands.

use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use std::collections::{BTreeSet, HashMap};
use std::sync::LazyLock;
use thiserror::Error;

#[cfg(target_os = "linux")]
#[path = "linux.rs"]
mod platform;
#[cfg(target_os = "macos")]
#[path = "macos.rs"]
mod platform;
#[cfg(windows)]
#[path = "windows.rs"]
mod platform;
#[cfg(test)]
mod tests;
#[cfg(unix)]
mod unix;

/// Expected failures. OS errors and executable paths never cross the IPC boundary.
#[derive(Debug, Error, PartialEq)]
pub enum PortError {
    #[error("socket table unavailable")]
    Read,
    #[error("process or socket changed")]
    Changed,
    #[error("process is protected")]
    Denied,
    #[error("exit was not confirmed")]
    Unconfirmed,
}

type Result<T> = std::result::Result<T, PortError>;

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "UPPERCASE")]
enum Protocol {
    Tcp,
    Udp,
}

/// A socket without a visible owner is still occupied and must be shown read-only.
#[derive(Clone, Debug, Eq, Ord, PartialEq, PartialOrd, Serialize)]
struct Socket {
    port: u16,
    pid: u32,
    protocol: Protocol,
    address: String,
    listening: bool,
}

struct Identity {
    name: String,
    // High-resolution creation time. None for other users or inaccessible processes.
    started: Option<u64>,
}

/// Public info for one distinct binding. One PID can hold several bindings per port.
#[derive(Debug, Serialize)]
pub struct Owner {
    #[serde(flatten)]
    socket: Socket,
    name: String,
    token: Option<String>,
}

/// A confirmation is valid only on the original host and for the original process and binding.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EndTarget {
    port: u16,
    pid: u32,
    token: String,
}

fn actionable(pid: u32) -> bool {
    pid > 1 && pid <= i32::MAX as u32 && pid != std::process::id()
}

fn signature(socket: &Socket, identity: &Identity) -> Option<Hmac<Sha256>> {
    static KEY: LazyLock<[u8; 32]> = LazyLock::new(rand::random);
    let started = identity.started.filter(|started| *started != 0)?;
    if !actionable(socket.pid) || identity.name.is_empty() {
        return None;
    }
    let mut mac = Hmac::new_from_slice(&*KEY).ok()?;
    mac.update(&started.to_le_bytes());
    mac.update(&socket.pid.to_le_bytes());
    mac.update(&socket.port.to_le_bytes());
    mac.update(&[socket.protocol as u8, u8::from(socket.listening)]);
    mac.update(socket.address.as_bytes());
    mac.update(&[0]);
    mac.update(identity.name.as_bytes());
    Some(mac)
}

fn owners(sockets: BTreeSet<Socket>, processes: HashMap<u32, Identity>) -> Vec<Owner> {
    sockets
        .into_iter()
        .filter(|socket| socket.port != 0)
        .map(|socket| {
            let process = processes.get(&socket.pid);
            let token = process
                .and_then(|info| signature(&socket, info))
                .map(|mac| hex::encode(mac.finalize().into_bytes()));
            let name = process.map(|info| info.name.clone()).unwrap_or_default();
            Owner {
                socket,
                name,
                token,
            }
        })
        .collect()
}

/// Collect a single local snapshot. Multiple clients of one listener do not duplicate its binding.
pub fn list() -> Result<Vec<Owner>> {
    let sockets = platform::sockets()?;
    let processes = platform::processes(&sockets);
    Ok(owners(sockets, processes))
}

fn verify(target: &EndTarget, sockets: &BTreeSet<Socket>, identity: &Identity) -> Result<u64> {
    let token = hex::decode(&target.token).map_err(|_| PortError::Changed)?;
    let matched = sockets
        .iter()
        .filter(|socket| socket.pid == target.pid && socket.port == target.port)
        .filter_map(|socket| signature(socket, identity))
        .any(|mac| mac.verify_slice(&token).is_ok());
    if !matched {
        return Err(PortError::Changed);
    }
    identity.started.ok_or(PortError::Denied)
}

/// Re-read ownership and process identity. Never fall back to killing an unverified numeric PID.
pub fn end(target: EndTarget) -> Result<()> {
    if !actionable(target.pid) || target.port == 0 || target.token.len() != 64 {
        return Err(PortError::Denied);
    }
    let sockets: BTreeSet<_> = platform::sockets()?
        .into_iter()
        .filter(|s| s.pid == target.pid && s.port == target.port)
        .collect();
    if sockets.is_empty() {
        return Err(PortError::Changed);
    }
    let processes = platform::processes(&sockets);
    let identity = processes.get(&target.pid).ok_or(PortError::Changed)?;
    let started = verify(&target, &sockets, identity)?;
    platform::end(target.pid, started)
}

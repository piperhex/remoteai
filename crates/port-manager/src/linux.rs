pub(super) use super::unix::{end, processes};
use super::{BTreeSet, HashMap, Identity, PortError, Protocol, Result, Socket};
use rustix::process::{getuid, pidfd_open, pidfd_send_signal, Pid, PidfdFlags, Signal};
use std::fs;
use std::net::{Ipv4Addr, Ipv6Addr};
use std::os::unix::fs::MetadataExt;

// /proc/net stores each 32-bit word in native byte order, including the four words of IPv6.
fn address(hex: &str) -> Option<String> {
    let word = |part| u32::from_str_radix(part, 16).ok().map(u32::to_ne_bytes);
    if hex.len() == 8 {
        return Some(Ipv4Addr::from(word(hex)?).to_string());
    }
    if hex.len() != 32 || !hex.is_ascii() {
        return None;
    }
    let mut bytes = [0; 16];
    for (index, chunk) in bytes.chunks_exact_mut(4).enumerate() {
        chunk.copy_from_slice(&word(&hex[index * 8..index * 8 + 8])?);
    }
    Some(Ipv6Addr::from(bytes).to_string())
}

fn parse(line: &str, protocol: Protocol) -> Option<(u64, Socket)> {
    let mut fields = line.split_ascii_whitespace();
    let (host, port) = fields.nth(1)?.split_once(':')?;
    let state = fields.nth(1)?;
    let inode = fields.nth(5)?.parse().ok()?;
    if protocol == Protocol::Tcp && matches!(state, "06" | "07") {
        return None; // TIME_WAIT and CLOSED have no live owner.
    }
    Some((
        inode,
        Socket {
            pid: 0,
            port: u16::from_str_radix(port, 16).ok()?,
            protocol,
            address: address(host)?,
            listening: protocol == Protocol::Tcp && state == "0A",
        },
    ))
}

fn socket_inode(entry: std::io::Result<fs::DirEntry>) -> Option<u64> {
    let target = fs::read_link(entry.ok()?.path()).ok()?;
    target
        .to_str()?
        .strip_prefix("socket:[")?
        .strip_suffix(']')?
        .parse()
        .ok()
}

fn find_owners(inodes: &mut HashMap<u64, Vec<u32>>) -> Result<()> {
    for entry in fs::read_dir("/proc")
        .map_err(|_| PortError::Read)?
        .flatten()
    {
        let Ok(pid) = entry.file_name().to_string_lossy().parse::<u32>() else {
            continue;
        };
        // Other users' descriptors may be hidden. Retain those ports without an end action.
        let Ok(files) = fs::read_dir(entry.path().join("fd")) else {
            continue;
        };
        for inode in files.filter_map(socket_inode) {
            if let Some(owners) = inodes.get_mut(&inode) {
                owners.push(pid);
            }
        }
    }
    Ok(())
}

pub(super) fn sockets() -> Result<BTreeSet<Socket>> {
    let mut entries = Vec::new();
    for (file, protocol) in [
        ("tcp", Protocol::Tcp),
        ("tcp6", Protocol::Tcp),
        ("udp", Protocol::Udp),
        ("udp6", Protocol::Udp),
    ] {
        let contents = match fs::read_to_string(format!("/proc/net/{file}")) {
            Ok(text) => text,
            Err(e) if file.ends_with('6') && e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(_) => return Err(PortError::Read),
        };
        entries.extend(
            contents
                .lines()
                .skip(1)
                .filter_map(|line| parse(line, protocol)),
        );
    }
    let mut owners = entries
        .iter()
        .map(|(inode, _)| (*inode, Vec::new()))
        .collect();
    find_owners(&mut owners)?;
    let mut sockets = BTreeSet::new();
    for (inode, socket) in entries {
        let pids = owners
            .get(&inode)
            .filter(|pids| !pids.is_empty())
            .map(Vec::as_slice)
            .unwrap_or(&[0]);
        for &pid in pids {
            sockets.insert(Socket {
                pid,
                ..socket.clone()
            });
        }
    }
    Ok(sockets)
}

// The comm field can contain spaces and parentheses. Count from the end of that field to starttime.
fn stat(pid: u32) -> Option<(u64, bool)> {
    let bytes = fs::read(format!("/proc/{pid}/stat")).ok()?;
    let last = bytes.iter().rposition(|&byte| byte == b')')?;
    let mut fields = std::str::from_utf8(&bytes[last + 1..])
        .ok()?
        .split_ascii_whitespace();
    let zombie = fields.next()? == "Z";
    Some((fields.nth(18)?.parse().ok()?, zombie))
}

pub(super) fn identity(pid: u32) -> Option<Identity> {
    let root = format!("/proc/{pid}");
    let name = fs::read_link(format!("{root}/exe"))
        .ok()
        .and_then(|path| {
            path.file_name()
                .map(|name| name.to_string_lossy().into_owned())
        })
        .or_else(|| {
            fs::read_to_string(format!("{root}/comm"))
                .ok()
                .map(|s| s.trim_end().to_owned())
        })?;
    let owned = fs::metadata(root).ok()?.uid() == getuid().as_raw();
    let started = stat(pid)
        .filter(|(_, zombie)| owned && !zombie)
        .map(|(time, _)| time);
    Some(Identity { name, started })
}

pub(super) fn signal(process: Pid, started: u64) -> Result<()> {
    // Keep a stable kernel reference. On kernels without pidfds never fall back to a racy kill(pid).
    let fd = pidfd_open(process, PidfdFlags::empty()).map_err(|_| PortError::Denied)?;
    if stat(process.as_raw_pid() as u32) != Some((started, false)) {
        return Err(PortError::Changed);
    }
    pidfd_send_signal(fd, Signal::KILL).map_err(|_| PortError::Denied)
}

pub(super) fn exited(pid: u32, started: u64) -> bool {
    stat(pid).is_some_and(|(time, zombie)| zombie || time != started)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kernel_table_includes_both_families_and_ignores_time_wait() {
        let tcp = "0: 0100007F:1F90 00000000:0000 0A 0:0 0:0 0 1000 0 4242 1";
        let (inode, socket) = parse(tcp, Protocol::Tcp).unwrap();
        assert_eq!(
            (inode, socket.port, socket.address.as_str()),
            (4242, 8080, "127.0.0.1")
        );
        assert!(socket.listening);
        assert!(parse(&tcp.replace("0A", "06"), Protocol::Tcp).is_none());
        assert_eq!(address("00000000000000000000000001000000").unwrap(), "::1");
    }
}

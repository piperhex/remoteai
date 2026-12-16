pub(super) use super::unix::{end, processes};
use super::{BTreeSet, Identity, PortError, Protocol, Result, Socket};
use rustix::process::{getuid, kill_process, Pid, Signal};
use std::mem::MaybeUninit;
use std::process::Command;

fn field<'a>(fields: &'a [u8], prefix: &[u8]) -> Option<&'a [u8]> {
    fields
        .split(|&byte| byte == 0)
        .find_map(|item| item.strip_prefix(prefix))
}

fn binding(pid: u32, fields: &[u8]) -> Option<Socket> {
    let protocol = match field(fields, b"P")? {
        b"TCP" => Protocol::Tcp,
        b"UDP" => Protocol::Udp,
        _ => return None,
    };
    let state = field(fields, b"TST=").unwrap_or_default();
    if matches!(state, b"CLOSED" | b"TIME_WAIT") {
        return None;
    }
    let endpoint = std::str::from_utf8(field(fields, b"n")?)
        .ok()?
        .split("->")
        .next()?;
    let (address, port) = endpoint.rsplit_once(':')?;
    let address = address.trim_matches(['[', ']']).to_string();
    Some(Socket {
        pid,
        port: port.parse().ok()?,
        protocol,
        address,
        listening: state == b"LISTEN",
    })
}

fn parse(output: &[u8]) -> BTreeSet<Socket> {
    let mut sockets = BTreeSet::new();
    let mut pid = None;
    for fields in output.split(|&byte| byte == b'\n') {
        match fields.first() {
            Some(b'p') => {
                pid = field(fields, b"p").and_then(|s| std::str::from_utf8(s).ok()?.parse().ok());
            }
            Some(b'f') => sockets.extend(pid.and_then(|pid| binding(pid, fields))),
            _ => {}
        }
    }
    sockets
}

pub(super) fn sockets() -> Result<BTreeSet<Socket>> {
    // Request only numeric network endpoints and machine-readable records from the system utility.
    let result = Command::new("/usr/sbin/lsof")
        .args(["-nP", "-iTCP", "-iUDP", "-F0pPfnT"])
        .output()
        .map_err(|_| PortError::Read)?;
    let empty = result.status.code() == Some(1) && result.stderr.is_empty();
    if !result.status.success() && !empty {
        return Err(PortError::Read);
    }
    Ok(parse(&result.stdout))
}

fn info(pid: u32) -> Option<libc::proc_bsdinfo> {
    let mut info = MaybeUninit::<libc::proc_bsdinfo>::uninit();
    let size = size_of::<libc::proc_bsdinfo>() as i32;
    // SAFETY: the buffer is aligned and sized for PROC_PIDTBSDINFO, read only after a full write.
    unsafe {
        let bytes = libc::proc_pidinfo(
            pid as i32,
            libc::PROC_PIDTBSDINFO,
            0,
            info.as_mut_ptr().cast(),
            size,
        );
        (bytes == size).then(|| info.assume_init())
    }
}

fn created(info: &libc::proc_bsdinfo) -> u64 {
    info.pbi_start_tvsec * 1_000_000 + info.pbi_start_tvusec
}

pub(super) fn identity(pid: u32) -> Option<Identity> {
    let info = info(pid)?;
    let bytes: Vec<_> = info
        .pbi_name
        .iter()
        .take_while(|&&c| c != 0)
        .map(|&c| c as u8)
        .collect();
    let uid = getuid().as_raw();
    let owned = info.pbi_uid == uid && info.pbi_ruid == uid && info.pbi_status != libc::SZOMB;
    Some(Identity {
        name: String::from_utf8_lossy(&bytes).into_owned(),
        started: owned.then(|| created(&info)),
    })
}

pub(super) fn signal(process: Pid, started: u64) -> Result<()> {
    // Darwin has no pidfd. Recheck the microsecond timestamp immediately before the signal.
    if info(process.as_raw_pid() as u32).as_ref().map(created) != Some(started) {
        return Err(PortError::Changed);
    }
    kill_process(process, Signal::KILL).map_err(|_| PortError::Denied)
}

pub(super) fn exited(pid: u32, started: u64) -> bool {
    info(pid).is_some_and(|info| info.pbi_status == libc::SZOMB || created(&info) != started)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numeric_lsof_records_only_use_the_local_side() {
        let entries = parse(
            b"p901\0\nf2\0PTCP\0n[::1]:9090->127.0.0.1:8080\0TST=ESTABLISHED\0\n\
                              f3\0PUDP\0n*:9090\0\nf4\0PTCP\0n*:8050\0TST=LISTEN\0\n",
        );
        assert_eq!(entries.len(), 3);
        assert!(entries.iter().all(|s| s.pid == 901 && s.port != 8080));
        assert!(entries.iter().any(|s| s.address == "::1"));
        assert!(entries.iter().any(|s| s.listening && s.port == 8050));
    }
}

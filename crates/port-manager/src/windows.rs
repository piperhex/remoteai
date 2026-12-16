use super::{BTreeSet, HashMap, Identity, PortError, Protocol, Result, Socket};
use std::net::{Ipv4Addr, Ipv6Addr};
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
use windows_sys::Win32::{
    Foundation::{ERROR_INSUFFICIENT_BUFFER, ERROR_SUCCESS, FILETIME, WAIT_OBJECT_0},
    NetworkManagement::IpHelper::{
        GetExtendedTcpTable, GetExtendedUdpTable, MIB_TCP6ROW_OWNER_PID, MIB_TCPROW_OWNER_PID,
        MIB_TCP_STATE_CLOSED, MIB_TCP_STATE_DELETE_TCB, MIB_TCP_STATE_LISTEN,
        MIB_TCP_STATE_TIME_WAIT, MIB_UDP6ROW_OWNER_PID, MIB_UDPROW_OWNER_PID,
        TCP_TABLE_OWNER_PID_ALL, UDP_TABLE_OWNER_PID,
    },
    Networking::WinSock::{AF_INET, AF_INET6},
    System::Threading::{
        GetProcessTimes, IsProcessCritical, OpenProcess, TerminateProcess, WaitForSingleObject,
        PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE,
    },
};

const TABLE_ATTEMPTS: usize = 5;
const EXIT_TIMEOUT_MS: u32 = 3000;

fn table(family: u16, protocol: Protocol) -> Result<Vec<u32>> {
    let mut buffer = Vec::<u32>::new();
    let mut bytes = 0;
    for _ in 0..TABLE_ATTEMPTS {
        let ptr = if buffer.is_empty() {
            std::ptr::null_mut()
        } else {
            buffer.as_mut_ptr().cast()
        };
        // SAFETY: bytes describes the writable DWORD buffer, or zero during the size query.
        // The API writes the required size again if the table grew between calls.
        let status = unsafe {
            match protocol {
                Protocol::Tcp => GetExtendedTcpTable(
                    ptr,
                    &mut bytes,
                    0,
                    family.into(),
                    TCP_TABLE_OWNER_PID_ALL,
                    0,
                ),
                Protocol::Udp => {
                    GetExtendedUdpTable(ptr, &mut bytes, 0, family.into(), UDP_TABLE_OWNER_PID, 0)
                }
            }
        };
        match status {
            ERROR_INSUFFICIENT_BUFFER => buffer.resize((bytes as usize).div_ceil(4), 0),
            ERROR_SUCCESS => return Ok(buffer),
            _ => return Err(PortError::Read),
        }
    }
    Err(PortError::Read)
}

fn ipv6(address: [u8; 16], scope: u32) -> String {
    let address = Ipv6Addr::from(address);
    if scope == 0 {
        address.to_string()
    } else {
        format!("{address}%{}", u32::from_be(scope))
    }
}

fn tcp(pid: u32, port: u32, state: u32, address: String) -> Option<Socket> {
    match state as i32 {
        MIB_TCP_STATE_CLOSED | MIB_TCP_STATE_TIME_WAIT | MIB_TCP_STATE_DELETE_TCB => None,
        _ => Some(Socket {
            pid,
            address,
            port: u16::from_be(port as u16),
            protocol: Protocol::Tcp,
            listening: state as i32 == MIB_TCP_STATE_LISTEN,
        }),
    }
}

fn udp(pid: u32, port: u32, address: String) -> Socket {
    Socket {
        pid,
        address,
        port: u16::from_be(port as u16),
        protocol: Protocol::Udp,
        listening: false,
    }
}

pub(super) fn sockets() -> Result<BTreeSet<Socket>> {
    let mut sockets = BTreeSet::new();
    // The four OWNER_PID tables all use a DWORD count followed by DWORD-aligned integer-only rows.
    macro_rules! rows {
        ($family:expr, $protocol:ident, $row:ty) => {{
            let data = table($family, Protocol::$protocol)?;
            let (&count, bytes) = data.split_first().ok_or(PortError::Read)?;
            if count as usize > std::mem::size_of_val(bytes) / size_of::<$row>() {
                return Err(PortError::Read);
            }
            // SAFETY: the row type below corresponds to the queried family and OWNER_PID class.
            // All fields accept any bit pattern. The length was checked and we copy before data drops.
            unsafe { std::slice::from_raw_parts(bytes.as_ptr().cast::<$row>(), count as usize) }.to_vec()
        }};
    }
    for row in rows!(AF_INET, Tcp, MIB_TCPROW_OWNER_PID) {
        let address = Ipv4Addr::from(row.dwLocalAddr.to_ne_bytes()).to_string();
        sockets.extend(tcp(row.dwOwningPid, row.dwLocalPort, row.dwState, address));
    }
    for row in rows!(AF_INET6, Tcp, MIB_TCP6ROW_OWNER_PID) {
        let address = ipv6(row.ucLocalAddr, row.dwLocalScopeId);
        sockets.extend(tcp(row.dwOwningPid, row.dwLocalPort, row.dwState, address));
    }
    for row in rows!(AF_INET, Udp, MIB_UDPROW_OWNER_PID) {
        let address = Ipv4Addr::from(row.dwLocalAddr.to_ne_bytes()).to_string();
        sockets.insert(udp(row.dwOwningPid, row.dwLocalPort, address));
    }
    for row in rows!(AF_INET6, Udp, MIB_UDP6ROW_OWNER_PID) {
        let address = ipv6(row.ucLocalAddr, row.dwLocalScopeId);
        sockets.insert(udp(row.dwOwningPid, row.dwLocalPort, address));
    }
    Ok(sockets)
}

fn open(pid: u32, access: u32) -> Result<OwnedHandle> {
    // SAFETY: only request process access, without inheritance, for an observed numeric PID.
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | access, 0, pid) };
    if handle.is_null() {
        return Err(PortError::Denied);
    }
    // SAFETY: OpenProcess transferred ownership of a valid, unique handle to the caller.
    Ok(unsafe { OwnedHandle::from_raw_handle(handle) })
}

fn created(handle: &OwnedHandle) -> Result<u64> {
    let mut critical = 0;
    let mut creation = FILETIME::default();
    let (mut exit, mut kernel, mut user) = Default::default();
    let raw = handle.as_raw_handle();
    // SAFETY: raw remains open and the output values are distinct, writable locals.
    unsafe {
        if IsProcessCritical(raw, &mut critical) == 0
            || critical != 0
            || GetProcessTimes(raw, &mut creation, &mut exit, &mut kernel, &mut user) == 0
        {
            return Err(PortError::Denied);
        }
    }
    Ok((u64::from(creation.dwHighDateTime) << 32) | u64::from(creation.dwLowDateTime))
}

pub(super) fn processes(sockets: &BTreeSet<Socket>) -> HashMap<u32, Identity> {
    let current = Pid::from_u32(std::process::id());
    let mut pids: Vec<_> = sockets.iter().map(|s| Pid::from_u32(s.pid)).collect();
    pids.push(current);
    pids.sort_unstable();
    pids.dedup();
    let mut system = System::new();
    system.refresh_processes_specifics(
        ProcessesToUpdate::Some(&pids),
        true,
        ProcessRefreshKind::nothing().with_user(UpdateKind::Always),
    );
    let user = system
        .process(current)
        .and_then(|process| process.user_id());
    system
        .processes()
        .iter()
        .map(|(pid, process)| {
            let pid = pid.as_u32();
            let started = if pid > 4 && user.is_some() && user == process.user_id() {
                open(pid, 0).and_then(|handle| created(&handle)).ok()
            } else {
                None
            };
            (
                pid,
                Identity {
                    name: process.name().to_string_lossy().into_owned(),
                    started,
                },
            )
        })
        .collect()
}

pub(super) fn end(pid: u32, started: u64) -> Result<()> {
    let handle = open(pid, PROCESS_TERMINATE | PROCESS_SYNCHRONIZE)?;
    if created(&handle)? != started {
        return Err(PortError::Changed);
    }
    // SAFETY: both calls operate on the same live handle whose exact creation time was verified.
    unsafe {
        if TerminateProcess(handle.as_raw_handle(), 1) == 0 {
            return Err(PortError::Denied);
        }
        if WaitForSingleObject(handle.as_raw_handle(), EXIT_TIMEOUT_MS) != WAIT_OBJECT_0 {
            return Err(PortError::Unconfirmed);
        }
    }
    Ok(())
}

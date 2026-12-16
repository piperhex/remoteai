use super::{platform, BTreeSet, HashMap, Identity, PortError, Result, Socket};
use rustix::process::{test_kill_process, Pid};
use std::time::{Duration, Instant};

pub(super) fn processes(sockets: &BTreeSet<Socket>) -> HashMap<u32, Identity> {
    let pids: BTreeSet<_> = sockets.iter().map(|socket| socket.pid).collect();
    pids.into_iter()
        .filter(|pid| *pid > 0)
        .filter_map(|pid| platform::identity(pid).map(|identity| (pid, identity)))
        .collect()
}

pub(super) fn end(pid: u32, started: u64) -> Result<()> {
    let process = Pid::from_raw(pid as i32).ok_or(PortError::Denied)?;
    platform::signal(process, started)?;
    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        if test_kill_process(process) == Err(rustix::io::Errno::SRCH)
            || platform::exited(pid, started)
        {
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(40));
    }
    Err(PortError::Unconfirmed)
}

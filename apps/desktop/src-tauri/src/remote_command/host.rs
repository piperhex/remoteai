//! Each authenticated control connection owns its commands and cancels all of them on disconnect.
use super::{agent_hub, executor, protocol::CommandOutput, state, CommandRequest, RemoteError};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, VecDeque},
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc, Arc,
    },
    time::{Duration, Instant},
};

// Shared across reconnecting control sockets until old processes actually terminate.
static EXECUTING: AtomicUsize = AtomicUsize::new(0);
const MAX_RECENT_COMMAND_IDS: usize = super::protocol::MAX_CONCURRENT_COMMANDS * 4;
const BACKGROUND_CHECK_INTERVAL: Duration = Duration::from_secs(1);

struct ExecutionGuard;
impl ExecutionGuard {
    fn acquire(limit: usize) -> super::Result<Self> {
        EXECUTING
            .try_update(Ordering::AcqRel, Ordering::Acquire, |count| {
                (count < limit).then_some(count + 1)
            })
            .map(|_| Self)
            .map_err(|_| RemoteError::Busy)
    }
}
impl Drop for ExecutionGuard {
    fn drop(&mut self) {
        EXECUTING.fetch_sub(1, Ordering::AcqRel);
    }
}

pub(crate) fn enabled() -> bool {
    super::root()
        .and_then(|root| state::incoming(&root))
        .is_ok()
}

struct ActiveCommand {
    cancelled: Arc<AtomicBool>,
    result: mpsc::Receiver<CompletedCommand>,
}

struct CompletedCommand {
    reply: Value,
    background: Option<BackgroundCommand>,
}

/// The target's authenticated connection owns surviving processes, independently of command slots.
struct BackgroundCommand {
    processes: executor::Background,
    grant: (PathBuf, String, String),
}

impl BackgroundCommand {
    fn authorized(&self) -> bool {
        let (root, id, token) = &self.grant;
        state::authorized(root, id, token)
    }
}

impl ActiveCommand {
    fn spawn(
        command_id: String,
        request: CommandRequest,
        grant: (PathBuf, String, String),
        guard: ExecutionGuard,
    ) -> super::Result<Self> {
        let (root, id, token) = grant;
        let cancelled = Arc::new(AtomicBool::new(false));
        let allowed = cancelled.clone();
        // One result slot per accepted command bounds memory and cannot overflow.
        let (sender, receiver) = mpsc::sync_channel(1);
        std::thread::Builder::new()
            .spawn(move || {
                let _guard = guard;
                let result = tauri::async_runtime::block_on(executor::execute(request, || {
                    !allowed.load(Ordering::Acquire) && state::authorized(&root, &id, &token)
                }));
                let (result, background) = match result {
                    Ok(run) => (Ok(run.output), run.background),
                    Err(error) => (Err(error), None),
                };
                let completed = CompletedCommand {
                    reply: response(command_id, result),
                    background: background.map(|processes| BackgroundCommand {
                        processes,
                        grant: (root, id, token),
                    }),
                };
                // A disconnected session drops both the result and any remaining processes.
                if sender.send(completed).is_err() {
                    eprintln!("remote command result discarded after connection closed");
                }
            })
            .map_err(|_| RemoteError::Execution)?;
        Ok(Self {
            cancelled,
            result: receiver,
        })
    }

    fn take_reply(&self, id: &str, jobs: &mut HashMap<String, BackgroundCommand>) -> Option<Value> {
        let completed = match self.result.try_recv() {
            Ok(completed) => completed,
            Err(mpsc::TryRecvError::Empty) => return None,
            Err(mpsc::TryRecvError::Disconnected) => {
                return Some(response(id.to_owned(), Err(RemoteError::Execution)));
            }
        };
        if let Some(background) = completed.background {
            // Cancel or revocation may have arrived while the successful result was queued.
            if self.cancelled.load(Ordering::Acquire) || !background.authorized() {
                return Some(response(id.to_owned(), Err(RemoteError::Cancelled)));
            }
            jobs.insert(id.to_owned(), background);
        }
        Some(completed.reply)
    }
}

type Grant = super::Result<(PathBuf, String, String)>;

pub(crate) struct CommandHost {
    agents: agent_hub::Actions,
    active: HashMap<String, ActiveCommand>,
    background: HashMap<String, BackgroundCommand>,
    last_cleanup: Instant,
    recent: VecDeque<String>,
}

impl CommandHost {
    pub(crate) fn new(agents: agent_hub::Actions) -> Self {
        Self {
            agents,
            active: HashMap::new(),
            background: HashMap::new(),
            last_cleanup: Instant::now(),
            recent: VecDeque::new(),
        }
    }

    /// Immediate rejections return to the socket loop, never queued or silently dropped.
    pub(crate) fn request(
        &mut self,
        command_id: String,
        request: CommandRequest,
        limit: usize,
    ) -> Option<Value> {
        let grant = super::root().and_then(|root| {
            let (id, token) = state::incoming(&root)?;
            Ok((root, id, token))
        });
        self.request_with_grant(command_id, request, (limit, grant))
    }

    fn request_with_grant(
        &mut self,
        command_id: String,
        request: CommandRequest,
        policy: (usize, Grant),
    ) -> Option<Value> {
        // Replayed IDs must not run twice or complete the original request with a busy error.
        if self.active.contains_key(&command_id)
            || self.background.contains_key(&command_id)
            || self.recent.contains(&command_id)
        {
            return None;
        }
        match self.start(&command_id, request, policy) {
            Ok(None) => None,
            Ok(Some(receipt)) => {
                self.recent.push_back(command_id.clone());
                self.trim_recent();
                Some(response(command_id, Ok(receipt)))
            }
            Err(error) => Some(response(command_id, Err(error))),
        }
    }

    fn start(
        &mut self,
        command_id: &str,
        request: CommandRequest,
        policy: (usize, Grant),
    ) -> super::Result<Option<CommandOutput>> {
        let (limit, grant) = policy;
        if !(1..=super::protocol::MAX_CONCURRENT_COMMANDS).contains(&limit) {
            return Err(RemoteError::InvalidRequest);
        }
        request.validate()?;
        let grant = grant?;
        if self.active.len() >= limit {
            return Err(RemoteError::Busy);
        }
        let guard = ExecutionGuard::acquire(limit)?;
        // Dispatch is the entire command. Agent output goes to the owning chat session.
        if agent_hub::is_action(&request) {
            return self.agents.execute(&request).map(Some);
        }
        let command = ActiveCommand::spawn(command_id.to_owned(), request, grant, guard)?;
        self.active.insert(command_id.to_owned(), command);
        Ok(None)
    }

    pub(crate) fn cancel(&mut self, command_id: &str) {
        if let Some(command) = self.active.get(command_id) {
            command.cancelled.store(true, Ordering::Release);
        }
        self.background.remove(command_id);
    }

    pub(crate) fn responses(&mut self) -> Vec<Value> {
        self.cleanup_background();
        let mut responses = Vec::new();
        self.active.retain(|id, command| {
            let Some(reply) = command.take_reply(id, &mut self.background) else {
                return true;
            };
            responses.push(reply);
            self.recent.push_back(id.clone());
            false
        });
        self.trim_recent();
        responses
    }

    fn cleanup_background(&mut self) {
        if self.background.is_empty() || self.last_cleanup.elapsed() < BACKGROUND_CHECK_INTERVAL {
            return;
        }
        self.last_cleanup = Instant::now();
        self.background
            .retain(|_, command| command.processes.active() && command.authorized());
    }

    fn trim_recent(&mut self) {
        while self.recent.len() > MAX_RECENT_COMMAND_IDS {
            self.recent.pop_front();
        }
    }
}

fn response(command_id: String, result: super::Result<super::protocol::CommandOutput>) -> Value {
    match result {
        Ok(data) => json!({"type":"remote-command-result", "commandId":command_id, "data":data}),
        Err(error) => {
            json!({"type":"remote-command-result", "commandId":command_id, "error":error.to_string()})
        }
    }
}

impl Drop for CommandHost {
    fn drop(&mut self) {
        for command in self.active.values() {
            command.cancelled.store(true, Ordering::Release);
        }
    }
}

#[cfg(test)]
#[path = "host_tests.rs"]
mod tests;

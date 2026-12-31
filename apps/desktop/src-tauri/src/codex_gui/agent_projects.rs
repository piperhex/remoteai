//! A Codex thread owns a private empty workspace on the agent and one immutable project on another PC.
//! The directory index, notifications and restored sessions all expose the same qualified project key.
pub(super) mod changes;
mod inputs;
pub(super) mod settings;

use super::{
    error::{GuiError, Result},
    platform::{comparable_path, execution_path},
    protocol::GuiRequest,
};
use crate::remote_command::project;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard, OnceLock},
};
use uuid::Uuid;

const PREFIX: &str = "project-";
const RECORDS: &str = ".agent-projects";

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Binding {
    pub key: String,
    pub grant: Uuid,
    folder: Uuid,
}

impl Binding {
    fn directory(&self, root: &Path) -> PathBuf {
        root.join(format!("{PREFIX}{}", self.folder))
    }

    pub fn cwd(&self, root: &Path) -> String {
        execution_path(&self.directory(root))
    }

    pub fn check_directory(&self, root: &Path) -> Result<()> {
        let path = self.directory(root);
        if !path.is_dir() || path.canonicalize().ok().as_ref() != Some(&path) {
            return Err(GuiError::ProjectComputer);
        }
        Ok(())
    }
}

#[derive(Default)]
struct Index {
    loaded: HashSet<String>,
    invalid: HashSet<(String, String)>,
    folders: HashMap<String, Binding>,
    threads: HashMap<(String, String), Binding>,
    active: HashMap<Uuid, Active>,
}

struct Active {
    owner: String,
    thread: String,
    writable: bool,
}

fn index() -> Result<MutexGuard<'static, Index>> {
    static PROJECTS: OnceLock<Mutex<Index>> = OnceLock::new();
    PROJECTS
        .get_or_init(Mutex::default)
        .lock()
        .map_err(|_| GuiError::ProjectComputer)
}

fn scope(root: &Path) -> String {
    comparable_path(&root.to_string_lossy())
}

/// Run only on the blocking startup worker. Readers do no disk I/O on the notification path.
pub(super) fn load(root: &Path) -> Result<()> {
    let key = scope(root);
    if index()?.loaded.contains(&key) {
        return Ok(());
    }
    let directory = root.join(RECORDS);
    fs::create_dir_all(&directory).map_err(|_| GuiError::Workspace)?;
    let mut restored = Vec::new();
    for entry in fs::read_dir(directory).map_err(|_| GuiError::Workspace)? {
        let path = entry.map_err(|_| GuiError::Workspace)?.path();
        if path.extension().and_then(|v| v.to_str()) != Some("json") {
            continue;
        }
        let Some(id) = path
            .file_stem()
            .and_then(|v| v.to_str())
            .and_then(|v| Uuid::parse_str(v).ok())
        else {
            continue;
        };
        let binding = fs::read(&path)
            .ok()
            .and_then(|data| serde_json::from_slice::<Binding>(&data).ok())
            .filter(|binding| project::split(&binding.key).is_ok());
        if let Some(binding) = binding {
            restored.push((id.to_string(), binding));
        } else {
            // A corrupt binding blocks only its own conversation, never the rest of Agent Hub.
            index()?.invalid.insert((key.clone(), id.to_string()));
        }
    }
    let mut state = index()?;
    for (thread, binding) in restored {
        state
            .folders
            .insert(comparable_path(&binding.cwd(root)), binding.clone());
        state.threads.insert((key.clone(), thread), binding);
    }
    state.loaded.insert(key);
    Ok(())
}

pub(super) fn display(path: &str, root: &str) -> Option<String> {
    if !path
        .strip_prefix(root)?
        .strip_prefix('/')?
        .starts_with(PREFIX)
    {
        return None;
    }
    // Missing metadata must never convert a project session to an ordinary projectless chat.
    Some(
        index()
            .ok()
            .and_then(|state| state.folders.get(path).map(|v| v.key.clone()))
            .unwrap_or_else(|| format!("{}unavailable", project::PREFIX)),
    )
}

pub(super) fn create(app: &tauri::AppHandle, root: &Path, key: String) -> Result<Binding> {
    let grant = project::create_codex(app, &key).map_err(|_| GuiError::ProjectComputer)?;
    let binding = Binding {
        key,
        grant,
        folder: Uuid::new_v4(),
    };
    fs::create_dir(binding.directory(root)).map_err(|_| GuiError::Workspace)?;
    binding.check_directory(root)?;
    index()?
        .folders
        .insert(comparable_path(&binding.cwd(root)), binding.clone());
    Ok(binding)
}

pub(super) fn prepare_start(
    app: &tauri::AppHandle,
    request: &mut GuiRequest,
    root: &Path,
) -> Result<()> {
    if let GuiRequest::Start { cwd: Some(cwd), .. } = request {
        if cwd.starts_with(project::PREFIX) {
            *cwd = create(app, root, cwd.clone())?.cwd(root);
        } else if display(&comparable_path(cwd), &scope(root)).is_some() {
            return Err(GuiError::ProjectComputer);
        }
    }
    Ok(())
}

pub(super) fn remember(root: &Path, thread: &str, binding: &Binding) -> Result<()> {
    let id = Uuid::parse_str(thread).map_err(|_| GuiError::ProjectComputer)?;
    let path = root.join(RECORDS).join(format!("{id}.json"));
    let data = serde_json::to_value(binding).map_err(|_| GuiError::ProjectComputer)?;
    crate::storage::write_json_atomic(&path, &data).map_err(|_| GuiError::ProjectComputer)?;
    index()?
        .threads
        .insert((scope(root), id.to_string()), binding.clone());
    Ok(())
}

fn by_thread(root: &Path, thread: &str) -> Result<Option<Binding>> {
    let state = index()?;
    let key = (scope(root), thread.to_owned());
    if state.invalid.contains(&key) {
        return Err(GuiError::ProjectComputer);
    }
    Ok(state.threads.get(&key).cloned())
}

pub(super) fn thread_ids(root: &Path) -> Result<HashSet<String>> {
    let state = index()?;
    let scope = scope(root);
    Ok(state
        .threads
        .keys()
        .chain(&state.invalid)
        .filter(|(dir, _)| dir == &scope)
        .map(|(_, id)| id.clone())
        .collect())
}

pub(super) fn bound(root: &Path, thread: &str) -> bool {
    by_thread(root, thread).map_or(true, |binding| binding.is_some())
}

pub(super) fn display_changes(root: &Path, thread: Option<&str>, value: &mut Value) {
    let thread = thread.or_else(|| value.pointer("/thread/id").and_then(Value::as_str));
    if thread.is_some_and(|id| bound(root, id)) {
        changes::show(value);
    }
}

pub(super) fn lookup(root: &Path, method: &str, params: &Value) -> Result<Option<Binding>> {
    let cwd = params["cwd"].as_str().unwrap_or_default();
    if method == "thread/start" {
        if cwd.is_empty() {
            return Ok(None);
        }
        let path = comparable_path(cwd);
        return Ok(index()?.folders.get(&path).cloned());
    }
    let found = by_thread(root, params["threadId"].as_str().unwrap_or_default())?;
    if let Some(binding) = &found {
        if !cwd.is_empty()
            && cwd != binding.key
            && comparable_path(cwd) != comparable_path(&binding.cwd(root))
        {
            return Err(GuiError::ProjectComputer);
        }
    } else if cwd.starts_with(project::PREFIX)
        || display(&comparable_path(cwd), &scope(root)).is_some()
    {
        return Err(GuiError::ProjectComputer);
    }
    Ok(found)
}

pub(super) fn prepare_existing(request: &mut GuiRequest, root: &Path) -> Result<()> {
    let (thread, cwd) = match request {
        GuiRequest::Resume { thread_id, cwd, .. }
        | GuiRequest::Fork { thread_id, cwd, .. }
        | GuiRequest::Send { thread_id, cwd, .. }
        | GuiRequest::SendBatch { thread_id, cwd, .. } => (thread_id, Some(cwd)),
        GuiRequest::Steer { thread_id, .. } => (thread_id, None),
        _ => return Ok(()),
    };
    let Some(binding) = by_thread(root, thread)? else {
        return Ok(());
    };
    if let Some(cwd) = cwd {
        if cwd
            .as_deref()
            .is_some_and(|path| !path.is_empty() && path != binding.key)
        {
            return Err(GuiError::ProjectComputer);
        }
        *cwd = Some(binding.cwd(root));
    }
    binding.check_directory(root)?;
    inputs::prepare(request, &binding.key)
}

pub(super) fn begin(owner: &str, grant: Uuid, thread: &str, writable: bool) -> Result<()> {
    let mut state = index()?;
    if state.active.contains_key(&grant) {
        return Err(GuiError::Busy);
    }
    state.active.insert(
        grant,
        Active {
            owner: owner.to_owned(),
            thread: thread.to_owned(),
            writable,
        },
    );
    Ok(())
}

pub(crate) fn permitted(grant: Uuid, name: &str) -> bool {
    index().is_ok_and(|state| {
        state.active.get(&grant).is_some_and(|access| {
            access.writable || matches!(name, "project_list" | "project_read")
        })
    })
}

pub(super) fn completed(owner: &str, params: &Value) {
    if let Some(thread) = params["threadId"].as_str() {
        finish(owner, thread);
    }
}

pub(super) fn finish(owner: &str, thread: &str) {
    if let Ok(mut state) = index() {
        state
            .active
            .retain(|_, access| access.owner != owner || access.thread != thread);
    }
}

pub(super) fn disconnected(owner: &str) {
    if let Ok(mut state) = index() {
        state.active.retain(|_, access| access.owner != owner);
    }
}

#[cfg(test)]
mod tests;

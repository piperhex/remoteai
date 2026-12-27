//! Window ownership for the viewing computer, independent of Android host lifetime.
//! The main WebView coordinates authenticated remote clients. Only registered windows
//! with a current binding may read local binary media directly.
mod coordinates;
mod placement;
mod pointer;
mod shell;

use remoteai_android_display::{
    workspace::{Action, Dock, WorkspaceManager, MAIN},
    Error, Manager, Reader, Reply, Request, Result,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager as _, Runtime, Webview, Window};
use uuid::Uuid;

const PREFIX: &str = "android-display-";
const LOCAL: &str = "local";

#[derive(Default)]
struct Scene {
    layout: WorkspaceManager,
    motion: Option<pointer::Motion>,
    sizes: HashMap<String, placement::Bounds>,
}

#[derive(Default)]
pub(crate) struct Registry {
    scopes: Mutex<HashMap<String, Arc<Mutex<Scene>>>>,
    // One physical pointer can only drag a single Android tab, even across host switches.
    dragging: Mutex<Option<(String, Uuid)>>,
}

impl Registry {
    fn claim(&self, scope: &str, token: Uuid) -> Result<bool> {
        let mut current = self.dragging.lock().map_err(|_| Error::Unavailable)?;
        if let Some((owner, ticket)) = current.as_ref() {
            if owner != scope || *ticket != token {
                return Err(Error::Busy);
            }
            return Ok(false);
        }
        *current = Some((scope.to_owned(), token));
        Ok(true)
    }

    fn release(&self, scope: &str, token: Uuid) {
        let mut current = self.dragging.lock().unwrap_or_else(|e| e.into_inner());
        if current
            .as_ref()
            .is_some_and(|(owner, ticket)| owner == scope && *ticket == token)
        {
            current.take();
        }
    }

    fn get(&self, scope: &str) -> Arc<Mutex<Scene>> {
        self.scopes
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .entry(scope.to_owned())
            .or_default()
            .clone()
    }

    pub(super) fn can_read(&self, label: &str, reader: Reader) -> bool {
        let Some(id) = label.strip_prefix(PREFIX) else {
            return false;
        };
        self.get(LOCAL)
            .lock()
            .is_ok_and(|s| s.layout.bound(id, reader.id, reader.binding))
    }

    /// Serialize the final input gate and one bounded control write with workspace
    /// transitions. An input queued before a move cannot run after ownership changes.
    pub(super) fn input(&self, manager: &Manager, request: Request) -> Result<Reply> {
        let Request::Input { id, binding, .. } = request else {
            return Err(Error::Invalid);
        };
        let scene = self.get(LOCAL);
        let scene = scene.lock().map_err(|_| Error::Unavailable)?;
        let layout = &scene.layout;
        if !layout
            .owner(id)
            .is_ok_and(|w| layout.controls(&w.id, id, binding))
        {
            return Err(Error::Replaced);
        }
        manager.request(request)
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Command {
    scope: String,
    actor: String,
    action: Action,
    #[serde(default)]
    docks: Vec<Dock>,
}

#[derive(Clone, Serialize)]
struct WindowKey {
    scope: String,
    id: String,
}

fn label(id: &str) -> String {
    if id == MAIN {
        MAIN.to_owned()
    } else {
        format!("{PREFIX}{id}")
    }
}

// The dashboard can also host parked browser WebViews. Tauri's WebviewWindow
// lookup rejects a multi-WebView window even while its primary renderer is live.
fn resolve<R: Runtime>(app: &AppHandle<R>, id: &str) -> Result<Window<R>> {
    app.get_window(&label(id)).ok_or(Error::Unavailable)
}

fn wayland() -> bool {
    cfg!(target_os = "linux")
        && std::env::var_os("WAYLAND_DISPLAY").is_some()
        && std::env::var("GDK_BACKEND").as_deref() != Ok("x11")
}

fn check_session<R: Runtime>(
    app: &AppHandle<R>,
    command: &Command,
    layout: &WorkspaceManager,
) -> Result<()> {
    if let Action::Frame { binding, .. } = command.action {
        let plan = layout.pending.as_ref().ok_or(Error::Replaced)?;
        let view = resolve(app, &plan.target)?;
        if !view.is_visible().unwrap_or(false) || view.is_minimized().unwrap_or(true) {
            return Err(Error::Unavailable);
        }
        if command.scope == LOCAL && !app.state::<Manager>().bound(plan.active, binding) {
            return Err(Error::Disconnected);
        }
    }
    if let Action::Bind { id, binding } = command.action {
        if command.scope == LOCAL && !app.state::<Manager>().bound(id, binding) {
            return Err(Error::Replaced);
        }
    }
    Ok(())
}

fn expiry(layout: &WorkspaceManager) -> Option<(Uuid, u64)> {
    if let Some(tx) = &layout.pending {
        return Some((tx.token, 18));
    }
    layout.drag.as_ref().map(|d| (d.token, 90))
}

fn deadline<R: Runtime>(app: &AppHandle<R>, scope: &str, (token, seconds): (Uuid, u64)) {
    let key = WindowKey {
        scope: scope.to_owned(),
        id: MAIN.to_owned(),
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(seconds)).await;
        tauri::async_runtime::spawn_blocking(move || invalidate(&app, &key, Some(token)));
    });
}

fn perform<R: Runtime>(app: &AppHandle<R>, request: &Command) -> Result<WorkspaceManager> {
    if request.scope.is_empty() || request.scope.len() > 2048 || request.actor.len() > 40 {
        return Err(Error::Invalid);
    }
    let registry = app.state::<Registry>();
    let branch = registry.get(&request.scope);
    let mut scene = branch.lock().map_err(|_| Error::Unavailable)?;
    if matches!(request.action, Action::Inspect) {
        return Ok(scene.layout.clone());
    }
    let ticket = match &request.action {
        Action::Drag { token, .. } => Some((*token, registry.claim(&request.scope, *token)?)),
        _ => scene.layout.drag.as_ref().map(|d| (d.token, false)),
    };
    let result = advance(app, request, &mut scene);
    if let Some((token, acquired)) = ticket {
        if (result.is_err() && acquired) || scene.layout.drag.is_none() {
            registry.release(&request.scope, token);
        }
    }
    result
}

fn advance<R: Runtime>(
    app: &AppHandle<R>,
    request: &Command,
    scene: &mut Scene,
) -> Result<WorkspaceManager> {
    check_session(app, request, &scene.layout)?;
    let (motion, hit) = pointer::track(app, request, scene)?;
    let mut after = scene.layout.clone();
    // Move only reserves membership. No window side effects run before validation.
    if let Action::Move { target, .. } = &request.action {
        if target != remoteai_android_display::workspace::NEW {
            resolve(app, target)?;
        }
    }
    after.apply(&request.actor, request.action.clone(), hit)?;
    // Fullscreen and moving a live window can both outrun the resize debounce.
    // Capture its last usable bounds before the shell changes or retires it.
    if matches!(
        request.action,
        Action::Fullscreen { enabled: true } | Action::Move { .. } | Action::Drag { .. }
    ) {
        placement::save_current(app, scene, &request.actor);
    }
    shell::Transition {
        request,
        before: scene,
        after: &after,
        motion,
    }
    .perform(app)?;
    if expiry(&scene.layout) != expiry(&after) {
        if let Some(lease) = expiry(&after) {
            deadline(app, &request.scope, lease);
        }
    }
    scene.motion = if after.drag.is_some() || after.pending.is_some() {
        motion.or(scene.motion)
    } else {
        None
    };
    scene.sizes.retain(|id, _| after.view(id).is_ok());
    scene.layout = after.clone();
    if matches!(
        request.action,
        Action::Frame { .. } | Action::Drag { drop: true, .. }
    ) {
        let key = WindowKey {
            scope: request.scope.clone(),
            id: request.actor.clone(),
        };
        if key.id != MAIN && after.pending.is_none() && after.view(&key.id).is_ok() {
            let app = app.clone();
            tauri::async_runtime::spawn_blocking(move || placement::save(&app, &key));
        }
    }
    Ok(after)
}

/// A vanished renderer, timed-out WebView initialization or missing mouse-up may never
/// strand a display. If the source disappeared, the main strip adopts its remaining tabs.
fn invalidate<R: Runtime>(app: &AppHandle<R>, key: &WindowKey, token: Option<Uuid>) {
    let request = Command {
        scope: key.scope.clone(),
        actor: key.id.clone(),
        action: token.map_or(Action::Lost, |token| Action::Cancel { token }),
        docks: Vec::new(),
    };
    if perform(app, &request).is_err() {
        return;
    } // Already committed, cancelled or destroyed.
    if app.emit_to(MAIN, "android-workspace-changed", key).is_err() {
        eprintln!("Android workspace recovery notice unavailable");
    }
}

/// Never enter the native window builder or wait for a scene lock on the WebView message thread.
#[tauri::command]
pub(crate) async fn android_workspace<R: Runtime>(
    webview: Webview<R>,
    request: Command,
) -> std::result::Result<WorkspaceManager, String> {
    super::authorize(&webview)?;
    let app = webview.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || perform(&app, &request))
        .await
        .map_err(|_| Error::Unavailable.to_string())?
        .map_err(|e| e.to_string())
}

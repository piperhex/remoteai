use super::*;
use remoteai_android_display::workspace::Workspace;
use std::sync::atomic::AtomicU64;
use tauri::utils::config::BackgroundThrottlingPolicy;
use tauri::{Emitter, Listener, WebviewUrl, WebviewWindow, WindowEvent};

#[derive(Clone, Serialize)]
struct CloseNotice {
    #[serde(flatten)]
    key: WindowKey,
    prompt: Uuid,
}

/// Wait for the guest to acknowledge *displaying* the dialog, never for the
/// user's decision. If either WebView is gone, adopt its tabs in the main
/// workspace. This fallback has no authority to end Android sessions.
fn request_close<R: Runtime>(app: AppHandle<R>, key: WindowKey) {
    tauri::async_runtime::spawn(async move {
        let notice = CloseNotice {
            key,
            prompt: Uuid::new_v4(),
        };
        let event = format!("android-workspace-prompt-{}", notice.prompt);
        let (send, receive) = tokio::sync::oneshot::channel();
        let listener = app.once(event, move |_| {
            // A late acknowledgement can race the recovery timeout.
            let _ = send.send(());
        });
        let delivered = app
            .emit_to(MAIN, "android-workspace-close", &notice)
            .is_ok();
        let shown = delivered
            && matches!(
                tokio::time::timeout(Duration::from_secs(5), receive).await,
                Ok(Ok(()))
            );
        app.unlisten(listener);
        if !shown {
            tauri::async_runtime::spawn_blocking(move || invalidate(&app, &notice.key, None));
        }
    });
}

fn events<R: Runtime>(view: &WebviewWindow<R>, key: WindowKey) {
    let app = view.app_handle().clone();
    let generation = Arc::new(AtomicU64::new(0));
    view.on_window_event(move |event| match event {
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            request_close(app.clone(), key.clone());
        }
        WindowEvent::Destroyed => {
            let app = app.clone();
            let key = key.clone();
            tauri::async_runtime::spawn_blocking(move || invalidate(&app, &key, None));
        }
        WindowEvent::Resized(_)
        | WindowEvent::Moved(_)
        | WindowEvent::ScaleFactorChanged { .. } => {
            placement::remember(&app, &key, &generation);
        }
        _ => {}
    });
}

fn create<R: Runtime>(
    app: &AppHandle<R>,
    scope: &str,
    window: &Workspace,
    following: bool,
) -> Result<Window<R>> {
    let key = WindowKey {
        scope: scope.to_owned(),
        id: window.id.clone(),
    };
    let route =
        WebviewUrl::App(format!("android-display.html#android-display/{}", window.id).into());
    let view = crate::webview_windows::builder(app, &label(&window.id), route)
        .title("Remote AI")
        .inner_size(placement::DEFAULT_SIZE.0, placement::DEFAULT_SIZE.1)
        .min_inner_size(placement::MIN_SIZE.0, placement::MIN_SIZE.1)
        .decorations(true)
        .resizable(true)
        .maximizable(true)
        .minimizable(true)
        .skip_taskbar(false)
        .focused(false)
        .visible(false)
        .disable_drag_drop_handler()
        .background_throttling(BackgroundThrottlingPolicy::Disabled)
        .on_document_title_changed(|window, title| {
            if window.set_title(&title).is_err() {
                eprintln!("Android window title unavailable");
            }
        })
        .build()
        .map_err(|_| Error::Unavailable)?;
    events(&view, key);
    let result = match placement::Bounds::load(&view, window.number) {
        Some(bounds) => bounds.restore(&view, !following),
        None if !following && !wayland() => view.center(),
        _ => Ok(()),
    };
    let view = view.as_ref().window();
    if result.is_err() {
        destroy(&view);
        return Err(Error::Unavailable);
    }
    Ok(view)
}

pub(super) fn focus<R: Runtime>(view: &Window<R>) -> Result<()> {
    if view.is_minimized().map_err(|_| Error::Unavailable)? {
        view.unminimize().map_err(|_| Error::Unavailable)?;
    }
    if !view.is_visible().map_err(|_| Error::Unavailable)? {
        view.show().map_err(|_| Error::Unavailable)?;
    }
    view.set_focus().map_err(|_| Error::Unavailable)
}

fn destroy<R: Runtime>(view: &Window<R>) {
    // An empty window never goes through the destructive close confirmation.
    if let Err(error) = view.destroy() {
        eprintln!("Failed to release empty Android window: {error}");
    }
}

/// When the dashboard disappears there is no JS coordinator to detach a local
/// reader. Wake its blocking read before Wry loses the HWND used for the reply.
/// Normal moves already released their source when the first frame was prepared.
fn retire<R: Runtime>(view: Window<R>, reader: Option<(Uuid, Uuid)>) {
    let Some((id, binding)) = reader else {
        return destroy(&view);
    };
    if let Err(error) = view.hide() {
        eprintln!("Failed to hide retiring Android window: {error}");
    }
    let manager = view.state::<Manager>().inner().clone();
    tauri::async_runtime::spawn(async move {
        // A successor may already have attached. Detach checks this exact binding.
        let _ = tauri::async_runtime::spawn_blocking(move || {
            manager.request(Request::Detach { id, binding })
        })
        .await;
        // Allow the final binary IPC response to reach the hidden WebView. A read
        // has an 850 ms deadline even if the host was unable to notify the reader.
        tokio::time::sleep(Duration::from_secs(1)).await;
        tauri::async_runtime::spawn_blocking(move || destroy(&view));
    });
}

fn follow<R: Runtime>(
    app: &AppHandle<R>,
    before: &Scene,
    after: &WorkspaceManager,
    motion: Option<pointer::Motion>,
) -> Result<()> {
    let previous = before.layout.drag.as_ref();
    let drag = after.drag.as_ref();
    if before.layout.pending.is_some() && after.pending.is_none() {
        restore_source(app, before, after);
    }
    let floating = drag.or(previous).and_then(|d| d.floating.as_deref());
    let Some(id) = floating else {
        return Ok(());
    };
    let reused = previous.or(drag).is_some_and(|d| d.source == id);
    if after.view(id).is_err() {
        return Ok(());
    }
    let window = resolve(app, id)?;
    let Some(motion) = motion else {
        if reused && drag.is_none() {
            if let Some(initial) = before.motion {
                pointer::restore(&window, initial)?;
            }
        }
        return Ok(());
    };
    let following = previous.is_some_and(|d| d.floating.is_some());
    let over_strip = drag.is_some_and(|d| d.hit.is_some());
    if !reused {
        return follow_preview(&window, motion, over_strip, following);
    }
    if motion.maximized && !following {
        window.unmaximize().map_err(|_| Error::Unavailable)?;
    }
    let docking = over_strip || after.pending.is_some();
    #[cfg(windows)]
    {
        // Keep mouse capture on a single-tab source without covering the destination.
        let covered = following && previous.is_some_and(|d| d.hit.is_some());
        if docking != covered {
            crate::webview_windows::set_drag_visibility(&window, !docking)
                .map_err(|_| Error::Unavailable)?;
        }
        if docking {
            return Ok(());
        }
    }
    let point = pointer::anchor(&window, motion);
    // Hiding a captured source can cancel pointer delivery on other window systems.
    #[cfg(not(windows))]
    let point = if docking {
        (point.0, motion.cursor.1.saturating_add(38))
    } else {
        point
    };
    pointer::position(&window, point, false)
}

/// A new preview never owns the pointer. Hide it as soon as a tab strip takes over.
fn follow_preview<R: Runtime>(
    window: &Window<R>,
    motion: pointer::Motion,
    over_strip: bool,
    following: bool,
) -> Result<()> {
    if over_strip {
        if window.is_visible().unwrap_or(false) {
            window.hide().map_err(|_| Error::Unavailable)?;
        }
        return Ok(());
    }
    // GTK's mouse grab already routes the drag to the source. Tao would
    // dereference an unrealized GdkWindow when making a hidden shell click-through.
    if !cfg!(target_os = "linux") && (motion.drop || !following) {
        window
            .set_ignore_cursor_events(!motion.drop)
            .map_err(|_| Error::Unavailable)?;
    }
    pointer::position(window, pointer::anchor(window, motion), true)
}

/// A single-tab source can follow the pointer in place. On failed handoff move it
/// back to its former position, without depending on the vanished destination.
fn restore_source<R: Runtime>(app: &AppHandle<R>, before: &Scene, after: &WorkspaceManager) {
    let Some(plan) = before.layout.pending.as_ref() else {
        return;
    };
    let Some(initial) = before.motion else {
        return;
    };
    if plan.source == MAIN
        || !after
            .view(&plan.source)
            .is_ok_and(|w| w.tabs == [plan.active])
    {
        return;
    }
    if let Ok(view) = resolve(app, &plan.source) {
        if pointer::restore(&view, initial).is_err() {
            eprintln!("Unable to restore the Android source window position");
        }
    }
}

fn reveal<R: Runtime>(
    app: &AppHandle<R>,
    actor: &str,
    action: &Action,
    after: &WorkspaceManager,
) -> Result<()> {
    let target = match action {
        Action::Select { id } => {
            Some(after.owner(*id)?.id.as_str()).filter(|target| *target != actor)
        }
        Action::Frame { .. } => Some(actor),
        Action::Move { target, .. } if target == MAIN => Some(MAIN),
        Action::Move { .. } | Action::Drag { drop: true, .. } => {
            after.pending.as_ref().map(|p| p.target.as_str())
        }
        _ => None,
    };
    if let Some(id) = target {
        focus(&resolve(app, id)?)?;
    }
    Ok(())
}

pub(super) struct Transition<'a> {
    pub request: &'a Command,
    pub before: &'a Scene,
    pub after: &'a WorkspaceManager,
    pub motion: Option<pointer::Motion>,
}

impl Transition<'_> {
    pub fn perform<R: Runtime>(&self, app: &AppHandle<R>) -> Result<()> {
        let added = self
            .after
            .windows
            .iter()
            .find(|w| self.before.layout.view(&w.id).is_err());
        let floating = self.motion.is_some();
        let provisional = added
            .map(|w| create(app, &self.request.scope, w, floating))
            .transpose()?;
        let result = self.update(app, provisional.as_ref());
        if result.is_err() {
            if let Some(window) = provisional {
                destroy(&window);
            }
            return result;
        }
        for old in &self.before.layout.windows {
            if old.id != MAIN && self.after.view(&old.id).is_err() {
                if let Ok(window) = resolve(app, &old.id) {
                    let reader = if self.request.scope == LOCAL {
                        self.before.layout.viewer(&old.id)
                    } else {
                        None
                    };
                    retire(window, reader);
                }
            }
        }
        Ok(())
    }

    fn update<R: Runtime>(&self, app: &AppHandle<R>, added: Option<&Window<R>>) -> Result<()> {
        if let Action::Pin { pinned } = &self.request.action {
            resolve(app, &self.request.actor)?
                .set_always_on_top(*pinned)
                .map_err(|_| Error::Unavailable)?;
        }
        if let Action::Fullscreen { enabled } = &self.request.action {
            resolve(app, &self.request.actor)?
                .set_fullscreen(*enabled)
                .map_err(|_| Error::Unavailable)?;
        }
        // A fast release can create and place the shell during the same IPC call.
        if let Some(motion) = self.motion.filter(|m| m.drop && m.free) {
            self.quick_drop(app, motion, added)?;
        }
        follow(app, self.before, self.after, self.motion)?;
        reveal(app, &self.request.actor, &self.request.action, self.after)
    }

    fn quick_drop<R: Runtime>(
        &self,
        app: &AppHandle<R>,
        motion: pointer::Motion,
        added: Option<&Window<R>>,
    ) -> Result<()> {
        if self
            .before
            .layout
            .drag
            .as_ref()
            .is_some_and(|d| d.floating.is_some())
        {
            return Ok(()); // Already follows the pointer.
        }
        if let Some(view) = added {
            return pointer::position(view, pointer::anchor(view, motion), false);
        }
        // A single tab dragged directly out and released before the next animation
        // frame reuses its existing window without creating a new renderer.
        let view = resolve(app, &self.request.actor)?;
        if motion.maximized {
            view.unmaximize().map_err(|_| Error::Unavailable)?;
        }
        pointer::position(&view, pointer::anchor(&view, motion), false)
    }
}

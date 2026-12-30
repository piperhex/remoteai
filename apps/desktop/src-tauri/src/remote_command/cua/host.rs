//! Each authenticated tools connection gets a private standard-permission CUA process.
//! Preserve snapshots between calls, never across disconnects, grants or accounts.
use super::{protocol, same_host, state, view::View, Access, Call, Failure, GuiCloudIdentity};
use crate::computer_use::ComputerSession;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::HashMap, path::PathBuf, sync::Arc, time::Duration};
use tauri::{AppHandle, Webview};
use tokio::sync::{mpsc, oneshot, Mutex, Semaphore};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

const MAX_SESSIONS: usize = 8;
const IDLE: Duration = Duration::from_secs(150);
// Stay inside the chat RPC's 60s deadline, including the driver's 10s startup.
const OPERATION: Duration = Duration::from_secs(45);
const BUSY: &str = "REMOTE_CUA_BUSY";
const INVALID: &str = "REMOTE_CUA_INVALID";
const DISABLED: &str = "REMOTE_CUA_DISABLED";
const UNKNOWN: &str = "REMOTE_CONVERSATION_UNKNOWN";

type Reply = Result<Value, &'static str>;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    identity: GuiCloudIdentity,
    call: Call,
}

struct Job {
    input: Request,
    reply: oneshot::Sender<Reply>,
}

struct Link {
    tx: mpsc::Sender<Job>,
    stop: CancellationToken,
    available: Arc<Semaphore>,
}

impl Drop for Link {
    fn drop(&mut self) {
        self.stop.cancel();
    }
}

#[derive(Default)]
pub(crate) struct Host(Mutex<HashMap<Uuid, Link>>);

impl Host {
    async fn run(&self, app: AppHandle, owner: Uuid, input: Request) -> Reply {
        input.call.validate().map_err(|_| INVALID)?;
        let (reply, receive) = oneshot::channel();
        let permit = {
            let mut sessions = self.0.lock().await;
            sessions.retain(|_, link| !link.tx.is_closed());
            if sessions.len() >= MAX_SESSIONS && !sessions.contains_key(&owner) {
                return Err(BUSY);
            }
            let link = sessions.entry(owner).or_insert_with(|| Link::open(app));
            let permit = link
                .available
                .clone()
                .try_acquire_owned()
                .map_err(|_| BUSY)?;
            link.tx
                .try_send(Job { input, reply })
                .map_err(|_| UNKNOWN)?;
            permit
        };
        let result = receive.await.unwrap_or(Err(UNKNOWN));
        drop(permit);
        result
    }
}

impl Link {
    fn open(app: AppHandle) -> Self {
        let (tx, mut rx) = mpsc::channel(1);
        let stop = CancellationToken::new();
        let cancel = stop.clone();
        tauri::async_runtime::spawn(async move {
            tokio::select! {
                biased;
                _ = cancel.cancelled() => {}
                _ = serve(app, &mut rx) => {}
            }
        });
        Self {
            tx,
            stop,
            available: Arc::new(Semaphore::new(1)),
        }
    }
}

#[tauri::command]
pub(crate) async fn remote_cua_tool(
    app: AppHandle,
    window: Webview,
    owner: Uuid,
    request: Request,
) -> Result<Value, String> {
    use tauri::Manager;
    if window.label() != "main" || owner.is_nil() {
        return Err(INVALID.into());
    }
    let device = request.call.device_id.clone();
    let result = app
        .state::<Host>()
        .run(app.clone(), owner, request)
        .await
        .map_err(String::from)?;
    Ok(json!({"deviceId":device,"result":result}))
}

#[tauri::command]
pub(crate) async fn remote_cua_close(
    window: Webview,
    host: tauri::State<'_, Host>,
    owner: Uuid,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err(INVALID.into());
    }
    host.0.lock().await.remove(&owner);
    Ok(())
}

struct Grant {
    access: Arc<Access>,
    gui: PathBuf,
    identity: GuiCloudIdentity,
    device: String,
}

impl Grant {
    async fn open(app: AppHandle, first: &Request) -> Result<Arc<Self>, &'static str> {
        let identity = first.identity.clone();
        let device = first.call.device_id.clone();
        tauri::async_runtime::spawn_blocking(move || {
            if !same_host(&app, &identity, &device) {
                return Err(INVALID);
            }
            let root = super::super::root().map_err(|_| DISABLED)?;
            let (home, token) = state::incoming(&root).map_err(|_| DISABLED)?;
            let gui = crate::codex_home::gui_home(&app).map_err(|_| DISABLED)?;
            Ok(Arc::new(Self {
                access: Arc::new(Access { root, home, token }),
                gui,
                identity,
                device,
            }))
        })
        .await
        .map_err(|_| DISABLED)?
    }

    fn matches(&self, input: &Request) -> bool {
        input.call.device_id == self.device
            && input.identity.base_url == self.identity.base_url
            && input.identity.user_id == self.identity.user_id
    }

    async fn allowed(self: &Arc<Self>, app: &AppHandle) -> bool {
        let (grant, app) = (self.clone(), app.clone());
        tauri::async_runtime::spawn_blocking(move || {
            grant.access.allowed()
                && same_host(&app, &grant.identity, &grant.device)
                && crate::codex_home::gui_home(&app).is_ok_and(|home| home == grant.gui)
        })
        .await
        .unwrap_or(false)
    }
}

async fn serve(app: AppHandle, rx: &mut mpsc::Receiver<Job>) {
    let Some(first) = rx.recv().await else { return };
    let grant = match Grant::open(app.clone(), &first.input).await {
        Ok(grant) => grant,
        Err(error) => {
            let _ = first.reply.send(Err(error));
            return;
        }
    };
    tokio::select! {
        biased;
        _ = grant.access.revoked() => {}
        _ = run_desktop(&app, &grant, first, rx) => {}
    }
}

async fn run_desktop(
    app: &AppHandle,
    grant: &Arc<Grant>,
    mut job: Job,
    rx: &mut mpsc::Receiver<Job>,
) {
    let mut desktop =
        match ComputerSession::connect_remote(grant.gui.clone(), protocol::supported).await {
            Ok(driver) => Desktop {
                driver,
                view: View::default(),
            },
            Err(_) => {
                let _ = job.reply.send(Err(DISABLED));
                return;
            }
        };
    loop {
        if job.reply.is_closed() || !grant.matches(&job.input) || !grant.allowed(app).await {
            let _ = job.reply.send(Err(DISABLED));
            return;
        }
        let end = job.input.call.tool == "end_session";
        let result = tokio::time::timeout(OPERATION, desktop.execute(job.input.call))
            .await
            .unwrap_or(Err(UNKNOWN));
        let failed = result.is_err();
        if !grant.allowed(app).await || job.reply.send(result).is_err() || failed || end {
            return;
        }
        job = tokio::select! {
            _ = tokio::time::sleep(IDLE) => return,
            _ = desktop.driver.revoked() => return,
            next = rx.recv() => match next { Some(job) => job, None => return },
        };
    }
}

struct Desktop {
    driver: ComputerSession,
    view: View,
}

impl Desktop {
    async fn execute(&mut self, call: Call) -> Reply {
        if !self.view.allows(&call) {
            return Err("REMOTE_CUA_INSPECT");
        }
        let result = if call.tool == "list_tools" {
            let info = protocol::describe(self.driver.tools(), &call.arguments)
                .map_err(|_| "REMOTE_CONVERSATION_UNSUPPORTED")?;
            protocol::text(info)
        } else {
            self.invoke(&call).await?
        };
        let result = protocol::result(result).map_err(|error| match error {
            Failure::TooLarge => "REMOTE_CUA_TOO_LARGE",
            _ => UNKNOWN,
        })?;
        self.view.observe(&call, &result);
        Ok(result)
    }

    async fn invoke(&mut self, call: &Call) -> Reply {
        if !self
            .driver
            .tools()
            .iter()
            .any(|tool| tool["name"] == call.tool)
        {
            return Err("REMOTE_CONVERSATION_UNSUPPORTED");
        }
        if call.tool == "launch_app" {
            // Only installed entries are launchable. No arbitrary paths, shell arguments or URLs.
            let apps = self
                .driver
                .call("list_apps", json!({}))
                .await
                .map_err(|_| DISABLED)?;
            if !known_app(&apps, &call.arguments) {
                return Err(INVALID);
            }
        }
        self.driver
            .call(&call.tool, call.driver_arguments())
            .await
            .map_err(|_| UNKNOWN)
    }
}

fn known_app(list: &Value, arguments: &Value) -> bool {
    let Some((key, value)) = arguments
        .as_object()
        .and_then(|fields| fields.iter().next())
    else {
        return false;
    };
    list["isError"] != true
        && list["structuredContent"]["apps"]
            .as_array()
            .is_some_and(|apps| apps.iter().any(|app| app.get(key) == Some(value)))
}

#[cfg(all(test, windows))]
#[path = "windows_test.rs"]
mod windows_test;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn launch_requires_an_exact_entry_from_the_target_application_list() {
        let list = json!({"structuredContent":{"apps":[{"bundle_id":"com.example.App"},
            {"launch_path":"C:/Apps/Editor.lnk"}]}});
        assert!(known_app(
            &list,
            &json!({"launch_path":"C:/Apps/Editor.lnk"})
        ));
        assert!(known_app(&list, &json!({"bundle_id":"com.example.App"})));
        assert!(!known_app(
            &list,
            &json!({"launch_path":"C:/Apps/Editor.lnk --arg"})
        ));
        assert!(!known_app(&list, &json!({"bundle_id":"com.example"})));
        assert!(!known_app(
            &json!({"isError":true}),
            &json!({"bundle_id":"com.example.App"})
        ));
    }

    #[test]
    fn grant_is_bound_to_the_account_server_and_receiving_device() {
        let device = Uuid::new_v4().to_string();
        let grant = Grant {
            access: Arc::new(Access {
                root: PathBuf::new(),
                home: "home".into(),
                token: "test".into(),
            }),
            gui: PathBuf::new(),
            identity: GuiCloudIdentity {
                base_url: "https://cloud.test".into(),
                user_id: "owner".into(),
            },
            device: device.clone(),
        };
        let mut request = Request {
            identity: grant.identity.clone(),
            call: Call::parse(json!({"deviceId":device,"tool":"list_apps"})).unwrap(),
        };
        assert!(grant.matches(&request));
        request.identity.base_url = "https://elsewhere.test".into();
        assert!(!grant.matches(&request));
        request.identity = grant.identity.clone();
        request.identity.user_id = "someone-else".into();
        assert!(!grant.matches(&request));
        request.identity = grant.identity.clone();
        request.call.device_id = Uuid::new_v4().to_string();
        assert!(!grant.matches(&request));
    }
}

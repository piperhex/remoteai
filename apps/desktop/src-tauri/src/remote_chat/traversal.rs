//! Authenticated chat access to the shared traversal engine. No caller-supplied destinations or keys.
use std::{collections::HashMap, sync::Arc, time::Duration};

use csw_chat_connectivity::{Connection, Event};
use serde::Deserialize;
use tauri::{ipc::Channel, AppHandle, Manager, Webview};
use tokio::sync::Mutex;

#[path = "traversal_bulk.rs"]
mod bulk;
#[path = "traversal_hosted.rs"]
pub(crate) mod hosted;
pub(crate) use bulk::*;

const UNAVAILABLE: &str = "暂时无法直连，正在尝试其他连接方式。";
const MAX_CONNECTIONS: usize = 8;

#[derive(Default)]
pub(crate) struct State(Mutex<HashMap<String, Arc<NativeConnection>>>);

struct NativeConnection {
    connection: Arc<Connection>,
    bulk_reader: Mutex<()>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MediaRequest {
    id: String,
    view_id: String,
    action: MediaAction,
}
#[derive(Deserialize)]
#[serde(rename_all = "kebab-case")]
enum MediaAction {
    Open,
    Status,
    Close,
}

/// Uses an existing authenticated native handle, never caller-provided destinations or credentials.
#[tauri::command]
pub(crate) async fn remote_native_media(
    app: AppHandle,
    window: Webview,
    request: MediaRequest,
) -> Result<serde_json::Value, String> {
    authorize(&window)?;
    media(&app, request).await
}

async fn media(app: &AppHandle, request: MediaRequest) -> Result<serde_json::Value, String> {
    let connection = app
        .state::<State>()
        .0
        .lock()
        .await
        .get(&request.id)
        .map(|path| path.connection.clone())
        .ok_or(UNAVAILABLE)?;
    let result = match request.action {
        MediaAction::Open => serde_json::to_value(
            connection
                .open_media(&request.view_id)
                .await
                .map_err(|_| UNAVAILABLE)?,
        ),
        MediaAction::Status => serde_json::to_value(
            connection
                .media_status(&request.view_id)
                .await
                .map_err(|_| UNAVAILABLE)?,
        ),
        MediaAction::Close => {
            connection.close_media(&request.view_id).await;
            Ok(serde_json::Value::Null)
        }
    };
    result.map_err(|_| UNAVAILABLE.into())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OpenRequest {
    session_id: String,
    #[serde(default)]
    bulk: bool,
}

#[derive(Deserialize)]
pub(crate) struct SendRequest {
    id: String,
    text: String,
}

async fn authorization(
    app: &AppHandle,
    session: String,
    owner: Option<String>,
) -> Result<super::tcp::TraversalGrant, String> {
    let state = app.state::<super::tcp::State>();
    let host = state.authority.clone();
    let client = state.client_authority.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(owner) = owner {
            return client.native_config_owned(&session, Some(&owner));
        }
        host.native_config(&session)
            .or_else(|_| client.native_config(&session))
    })
    .await
    .map_err(|_| UNAVAILABLE.to_string())?
    .map_err(|_| UNAVAILABLE.to_string())
}

fn authorize(window: &Webview) -> Result<(), String> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err(UNAVAILABLE.into())
    }
}

#[tauri::command]
pub(crate) async fn remote_native_path_open(
    app: AppHandle,
    window: Webview,
    request: OpenRequest,
    events: Channel<Event>,
) -> Result<String, String> {
    authorize(&window)?;
    open(app, request, events, None).await
}

async fn open(
    app: AppHandle,
    request: OpenRequest,
    events: Channel<Event>,
    owner: Option<String>,
) -> Result<String, String> {
    let grant = authorization(&app, request.session_id.clone(), owner.clone()).await?;
    let candidates = if grant.agent_hub {
        let store = super::p2p::Store::new(&app);
        tauri::async_runtime::spawn_blocking(move || store.read()?.traversal())
            .await
            .map_err(|_| UNAVAILABLE)?
            .map_err(|_| UNAVAILABLE)?
    } else {
        Default::default()
    };
    let state = app.state::<State>();
    let mut connections = state.0.lock().await;
    if connections.len() >= MAX_CONNECTIONS {
        return Err(UNAVAILABLE.into());
    }
    let connection = Connection::start_with_candidates(grant.config, request.bulk, candidates)
        .map_err(|_| UNAVAILABLE)?;
    let id = uuid::Uuid::new_v4().to_string();
    connections.insert(
        id.clone(),
        Arc::new(NativeConnection {
            connection: connection.clone(),
            bulk_reader: Mutex::new(()),
        }),
    );
    drop(connections);
    tauri::async_runtime::spawn(forward(
        app,
        id.clone(),
        (request.session_id, owner),
        (connection, events),
    ));
    Ok(id)
}

async fn forward(
    app: AppHandle,
    id: String,
    session: (String, Option<String>),
    output: (Arc<Connection>, Channel<Event>),
) {
    let (connection, events) = output;
    let mut timer = tokio::time::interval(Duration::from_secs(1));
    loop {
        tokio::select! {
            _ = timer.tick() => match authorization(&app, session.0.clone(), session.1.clone()).await {
                Ok(grant) => if connection.renew(grant.config.expires_at).is_err() { break; },
                Err(_) => break,
            },
            event = connection.receive() => {
                let Some(event) = event else { break; };
                let closed = matches!(event, Event::Closed);
                if events.send(event).is_err() || closed { break; }
            }
        }
    }
    connection.close();
    app.state::<State>().0.lock().await.remove(&id);
    // A disposed WebView has no receiver; its connection was still released above.
    if let Err(error) = events.send(Event::Closed) {
        eprintln!("Chat path receiver closed: {error}");
    }
}

#[tauri::command]
pub(crate) async fn remote_native_path_send(
    app: AppHandle,
    window: Webview,
    request: SendRequest,
) -> Result<(), String> {
    authorize(&window)?;
    send(&app, request).await
}

async fn send(app: &AppHandle, request: SendRequest) -> Result<(), String> {
    let connection = app
        .state::<State>()
        .0
        .lock()
        .await
        .get(&request.id)
        .map(|path| path.connection.clone())
        .ok_or(UNAVAILABLE)?;
    connection
        .send(request.text)
        .await
        .map_err(|_| UNAVAILABLE.into())
}

#[tauri::command]
pub(crate) async fn remote_native_path_close(
    app: AppHandle,
    window: Webview,
    id: String,
) -> Result<(), String> {
    authorize(&window)?;
    close(&app, &id).await;
    Ok(())
}

pub(crate) async fn close(app: &AppHandle, id: &str) {
    if let Some(connection) = app.state::<State>().0.lock().await.remove(id) {
        connection.connection.close();
    }
}

#[tauri::command]
pub(crate) async fn remote_chat_local_addresses(
    window: Webview,
    app: AppHandle,
    group_id: Option<String>,
) -> Result<Vec<String>, String> {
    authorize(&window)?;
    app.state::<super::tcp::State>()
        .local_addresses(group_id)
        .await
        .map_err(|_| UNAVAILABLE.into())
}

/// Raw IPC batches share the relay IPC memory budget and never enter the chat message queue.
#[tauri::command]
pub(crate) async fn remote_native_bulk_send(
    app: AppHandle,
    window: Webview,
    request: tauri::ipc::Request<'_>,
) -> Result<(), String> {
    authorize(&window)?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(UNAVAILABLE.into());
    };
    let header = |name| {
        request
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .ok_or(UNAVAILABLE)
    };
    let id = header("x-file-bulk-handle")?;
    uuid::Uuid::parse_str(id).map_err(|_| UNAVAILABLE)?;
    let generation = header("x-file-bulk-generation")?
        .parse::<u64>()
        .map_err(|_| UNAVAILABLE)?;
    send_bulk(&app, id, generation, bytes).await
}

async fn send_bulk(app: &AppHandle, id: &str, generation: u64, bytes: &[u8]) -> Result<(), String> {
    let _memory = super::bulk::reserve_bytes(bytes.len()).map_err(|_| UNAVAILABLE)?;
    let connection = app
        .state::<State>()
        .0
        .lock()
        .await
        .get(id)
        .map(|path| path.connection.clone())
        .ok_or(UNAVAILABLE)?;
    connection
        .send_bulk(generation, bytes.to_vec())
        .await
        .map_err(|_| UNAVAILABLE.into())
}

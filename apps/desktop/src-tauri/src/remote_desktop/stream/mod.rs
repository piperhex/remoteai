//! Encoded desktop video stays in native WebRTC; only signaling and settings cross the WebView boundary.
#[cfg(windows)]
mod annex_b;
#[cfg(any(windows, target_os = "macos"))]
mod audio;
#[cfg(windows)]
mod audio_packet;
#[cfg(any(windows, target_os = "macos"))]
mod candidates;
#[cfg(any(windows, target_os = "macos"))]
mod capture_recovery;
mod codec;
#[cfg(any(windows, target_os = "macos"))]
mod direct;
#[cfg(windows)]
pub(super) mod encoder;
#[cfg(target_os = "macos")]
#[path = "macos_encoder.rs"]
pub(super) mod encoder;
#[cfg(any(windows, target_os = "macos"))]
mod failure;
#[cfg(any(windows, target_os = "macos"))]
mod feedback;
mod model;
#[cfg(any(windows, target_os = "macos"))]
mod native;
#[cfg(all(test, windows))]
mod native_test;
#[cfg(any(windows, target_os = "macos"))]
mod pacing;
#[cfg(all(test, windows))]
mod phone_test;
#[cfg(all(test, windows))]
pub(crate) use pacing::Pacer;
#[cfg(any(windows, target_os = "macos"))]
mod packets;
#[cfg(any(windows, target_os = "macos"))]
mod peer;
#[cfg(any(windows, target_os = "macos"))]
pub(crate) mod privacy;
#[cfg(any(windows, target_os = "macos"))]
mod pump;
#[cfg(any(windows, target_os = "macos"))]
mod rate_control;
#[cfg(any(windows, target_os = "macos"))]
mod relay;
#[cfg(any(windows, target_os = "macos"))]
mod resolution;
#[cfg(any(windows, target_os = "macos"))]
mod sample;
#[cfg(any(windows, target_os = "macos"))]
mod signaling;
#[cfg(all(test, windows))]
mod stack_test;
#[cfg(any(windows, target_os = "macos"))]
pub(crate) mod tablet;
#[cfg(any(windows, target_os = "macos"))]
mod turn_transport;
mod video_profile;
use super::{safe_error, DesktopError};
pub(crate) use model::*;

#[cfg(any(windows, target_os = "macos"))]
const MAX_CANDIDATES: usize = 128;
#[cfg(any(windows, target_os = "macos"))]
static STREAMS: tokio::sync::Mutex<
    std::collections::BTreeMap<String, std::sync::Arc<native::Stream>>,
> = tokio::sync::Mutex::const_new(std::collections::BTreeMap::new());

#[cfg(any(windows, target_os = "macos"))]
async fn current(id: &str) -> super::Result<std::sync::Arc<native::Stream>> {
    STREAMS
        .lock()
        .await
        .get(id)
        .cloned()
        .ok_or(DesktopError::Expired)
}

#[cfg(windows)]
pub(super) async fn send_clipboard_file(
    id: &str,
    event: super::clipboard_stream::ReadEvent,
) -> super::clipboard::ClipboardResult<()> {
    use super::clipboard::ClipboardError;
    let stream = current(id).await.map_err(|_| ClipboardError::Access)?;
    if *stream.cancel.borrow() {
        return Err(ClipboardError::Access);
    }
    let peer = std::sync::Arc::clone(&stream.peer.borrow());
    let channel = if stream.separate_clipboard {
        &peer.clipboard
    } else {
        &peer.controls
    };
    let message = serde_json::to_string(&event).map_err(|_| ClipboardError::Invalid)?;
    channel
        .send_text(message)
        .await
        .map_err(|_| ClipboardError::Access)?;
    Ok(())
}

#[tauri::command]
pub(crate) async fn remote_desktop_stream_available(app: tauri::AppHandle) -> bool {
    #[cfg(any(windows, target_os = "macos"))]
    {
        use tauri::Manager;
        let Ok(directory) = app.path().resource_dir() else {
            return false;
        };
        tauri::async_runtime::spawn_blocking(move || encoder::runtime_path(directory).is_ok())
            .await
            .unwrap_or(false)
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = app;
        false
    }
}

pub(super) async fn revoke() {
    #[cfg(any(windows, target_os = "macos"))]
    {
        tablet::revoke().await;
        let active = std::mem::take(&mut *STREAMS.lock().await);
        for stream in active.into_values() {
            stream.close().await;
        }
    }
}

#[tauri::command]
pub(crate) async fn remote_desktop_stream_open<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    request: OpenRequest,
) -> std::result::Result<Offer, String> {
    #[cfg(windows)]
    if crate::desktop_service::delegation::delegated(&request.id) {
        return crate::desktop_service::delegation::call(
            "remote_desktop_stream_open",
            &request.id,
            serde_json::json!({"request":&request}),
        )
        .await;
    }
    #[cfg(any(windows, target_os = "macos"))]
    {
        use tauri::Manager;
        let directory = app
            .path()
            .resource_dir()
            .map_err(|_| safe_error(DesktopError::Platform))?;
        open_at(directory, request).await
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = (app, request);
        Err(safe_error(DesktopError::Unsupported))
    }
}

#[cfg(any(windows, target_os = "macos"))]
pub(super) async fn open_at(
    directory: std::path::PathBuf,
    request: OpenRequest,
) -> std::result::Result<Offer, String> {
    let id = request.id.clone();
    let path = tauri::async_runtime::spawn_blocking(move || {
        super::with_lease(&id, |_| encoder::runtime_path(directory))
    })
    .await
    .map_err(|_| safe_error(DesktopError::Platform))?
    .map_err(safe_error)?;
    let mut active = STREAMS.lock().await;
    if active
        .get(&request.id)
        .is_some_and(|stream| !*stream.cancel.borrow())
    {
        return Err(safe_error(DesktopError::Invalid));
    }
    #[cfg(windows)]
    let session_id = request.id.clone();
    let (stream, offer) = match native::Stream::open(path, request).await {
        Ok(opened) => opened,
        Err(error) => {
            #[cfg(windows)]
            if let Err(cleanup) = tauri::async_runtime::spawn_blocking(move || {
                if super::with_lease(&session_id, |session| {
                    Ok(session
                        .privacy
                        .as_ref()
                        .is_some_and(|guard| !guard.is_privacy()))
                })? {
                    super::close(&session_id)?;
                }
                Ok(())
            })
            .await
            .unwrap_or(Err(DesktopError::Platform))
            {
                eprintln!("screen-off capture cleanup: {cleanup}");
            }
            return Err(safe_error(error));
        }
    };
    active.retain(|_, stream| !*stream.cancel.borrow());
    active.insert(stream.id.clone(), stream);
    Ok(offer)
}

#[tauri::command]
pub(crate) async fn remote_desktop_stream_signal(
    request: SignalRequest,
) -> std::result::Result<SignalReply, String> {
    #[cfg(windows)]
    if crate::desktop_service::delegation::delegated(&request.id) {
        return crate::desktop_service::delegation::call(
            "remote_desktop_stream_signal",
            &request.id,
            serde_json::json!({"request":&request}),
        )
        .await;
    }
    #[cfg(any(windows, target_os = "macos"))]
    {
        current(&request.id)
            .await
            .map_err(safe_error)?
            .signal(request)
            .await
            .map_err(safe_error)
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = request;
        Err(safe_error(DesktopError::Unsupported))
    }
}

#[tauri::command]
pub(crate) async fn remote_desktop_stream_update(
    id: String,
    profile: Profile,
) -> std::result::Result<(), String> {
    #[cfg(windows)]
    if crate::desktop_service::delegation::delegated(&id) {
        return crate::desktop_service::delegation::call(
            "remote_desktop_stream_update",
            &id,
            serde_json::json!({"profile":profile}),
        )
        .await;
    }
    #[cfg(any(windows, target_os = "macos"))]
    {
        let mut profile = profile.validate().map_err(safe_error)?;
        let stream = current(&id).await.map_err(safe_error)?;
        // Settings changes cannot change an already negotiated RTP codec.
        profile.codec = stream.profile.borrow().codec;
        if *stream.profile.borrow() != profile {
            stream.profile.send_replace(profile);
        }
        Ok(())
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = (id, profile);
        Err(safe_error(DesktopError::Unsupported))
    }
}

#[tauri::command]
pub(crate) async fn remote_desktop_stream_status(
    id: String,
) -> std::result::Result<StreamStats, String> {
    #[cfg(windows)]
    if crate::desktop_service::delegation::delegated(&id) {
        return crate::desktop_service::delegation::call(
            "remote_desktop_stream_status",
            &id,
            serde_json::json!({}),
        )
        .await;
    }
    #[cfg(any(windows, target_os = "macos"))]
    {
        Ok(current(&id).await.map_err(safe_error)?.status().await)
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = id;
        Err(safe_error(DesktopError::Unsupported))
    }
}

#[tauri::command]
pub(crate) async fn remote_desktop_stream_close(id: String) -> std::result::Result<(), String> {
    #[cfg(windows)]
    if crate::desktop_service::delegation::delegated(&id) {
        return crate::desktop_service::delegation::call(
            "remote_desktop_stream_close",
            &id,
            serde_json::json!({}),
        )
        .await;
    }
    #[cfg(any(windows, target_os = "macos"))]
    {
        let stream = STREAMS.lock().await.remove(&id);
        if let Some(stream) = stream {
            stream.close().await;
        }
    }
    super::remote_desktop_close(id).await
}

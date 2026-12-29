//! Apply snapshots only to the configured HTTPS server, including when signaling connects later.
use super::{
    policy::{Policy, Preferences},
    Error, Result, Service,
};
use std::{sync::Arc, time::Duration};
use tauri::{AppHandle, Manager, Runtime};
use tokio::sync::watch;

const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
pub(crate) const MAX_POLICY_BYTES: usize = 4096;

#[derive(Clone)]
enum Source {
    Pushed(Preferences),
    Legacy,
}

struct Feed {
    policy: watch::Sender<Option<(String, Source)>>,
    android: watch::Sender<Option<(String, String)>>,
}

pub(super) fn setup<R: Runtime>(app: &AppHandle<R>, service: Arc<Service>) {
    let (policy, receiver) = watch::channel(None);
    let (android, releases) = watch::channel(None);
    app.manage(Feed { policy, android });
    tauri::async_runtime::spawn(run(service.clone(), receiver));
    tauri::async_runtime::spawn(super::android::run(service, releases));
}

pub(crate) fn clear_client_updates<R: Runtime>(app: &AppHandle<R>) {
    if let Some(feed) = app.try_state::<Feed>() {
        feed.policy.send_replace(None);
        feed.android.send_replace(None);
    }
}

pub(crate) fn client_update<R: Runtime>(
    app: &AppHandle<R>,
    base: &str,
    topic: &str,
    data: &serde_json::Value,
) {
    let Some(feed) = app.try_state::<Feed>() else {
        return;
    };
    let Some(base) = crate::cloud::device_websocket_url(base, "device-switch")
        .ok()
        .and_then(|url| super::mirror::base_from_socket(&url))
    else {
        return;
    };
    match topic {
        "update-sharing" => {
            if let Ok(settings) = serde_json::from_value(data.clone()) {
                feed.policy
                    .send_replace(Some((base, Source::Pushed(settings))));
            }
        }
        "releases" => {
            let release = data["native"].as_str().map(|tag| (base, tag.to_owned()));
            feed.android.send_if_modified(|last| {
                if *last == release {
                    return false;
                }
                *last = release;
                true
            });
        }
        "unavailable" => {
            feed.policy
                .send_replace(Some((base.clone(), Source::Legacy)));
            feed.android.send_replace(Some((base, String::new())));
        }
        _ => {}
    }
}

async fn run(service: Arc<Service>, mut updates: watch::Receiver<Option<(String, Source)>>) {
    let mut server = service.mirror_base.subscribe();
    let mut source = updates.borrow_and_update().clone();
    loop {
        let base = server.borrow_and_update().clone();
        if let Some(base) = base {
            tokio::select! {
                result = apply(&service.policy, &base, &mut source) => {
                    if result.is_err() {
                        eprintln!("Download settings unavailable");
                    }
                }
                changed = updates.changed() => {
                    if changed.is_err() { return; }
                    source = updates.borrow_and_update().clone();
                    continue;
                }
            }
        }
        tokio::select! {
            changed = server.changed() => { if changed.is_err() { return; } }
            changed = updates.changed() => {
                if changed.is_err() { return; }
                source = updates.borrow_and_update().clone();
            }
        }
    }
}

async fn apply(policy: &Policy, base: &str, source: &mut Option<(String, Source)>) -> Result<()> {
    let Some((_, source)) = source.as_mut().filter(|(server, _)| server == base) else {
        return policy.apply(base, Preferences::default()).await;
    };
    if let Source::Pushed(settings) = source {
        return policy.apply(base, settings.clone()).await;
    }
    // Exactly one request for an unsupported server, even if the device socket reconnects.
    *source = Source::Pushed(Preferences::default());
    let client = reqwest::Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .build()
        .map_err(|_| Error::Unavailable)?;
    refresh(&client, policy, base).await?;
    *source = Source::Pushed(policy.preferences());
    Ok(())
}

async fn refresh(client: &reqwest::Client, policy: &Policy, base: &str) -> Result<()> {
    let mut response = client
        .get(format!(
            "{}/update-sharing/settings",
            base.trim_end_matches('/')
        ))
        .send()
        .await
        .map_err(|_| Error::Unavailable)?
        .error_for_status()
        .map_err(|_| Error::Unavailable)?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| Error::Unavailable)? {
        if bytes.len().saturating_add(chunk.len()) > MAX_POLICY_BYTES {
            return Err(Error::Invalid);
        }
        bytes.extend_from_slice(&chunk);
    }
    let settings: Preferences = serde_json::from_slice(&bytes).map_err(|_| Error::Invalid)?;
    policy.apply(base, settings).await
}

#[cfg(test)]
#[path = "remote_policy_tests.rs"]
mod tests;

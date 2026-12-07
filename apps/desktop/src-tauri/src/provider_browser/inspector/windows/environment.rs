use super::device::call;
use super::{BrowserError, Result};
use crate::provider_browser::{
    automation::devtools,
    user_agents::{environment::Environment, identity, Identity},
};
use serde_json::json;
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::{Manager, Webview};

#[derive(Default)]
struct Originals(Mutex<HashMap<String, u64>>);

pub(super) fn settings(view: &Webview) -> Result<Environment> {
    Ok(match identity(view.app_handle())? {
        Identity::Custom { environment, .. } => *environment,
        _ => Environment::default(),
    })
}
pub(super) async fn regional(view: &Webview, env: &Environment, mobile: bool) -> Result<()> {
    call(
        view,
        "Emulation.setTimezoneOverride",
        json!({"timezoneId": env.timezone}),
    )
    .await?;
    call(
        view,
        "Emulation.setLocaleOverride",
        json!({"locale": env.language}),
    )
    .await?;
    cores(view, env.device(mobile).hardware_concurrency).await
}
async fn cores(view: &Webview, count: Option<u16>) -> Result<()> {
    view.app_handle().manage(Originals::default());
    let state = view.state::<Originals>();
    let original = state
        .0
        .lock()
        .map_err(|_| BrowserError::Unavailable)?
        .get(view.label())
        .copied();
    let count = match (count, original) {
        (None, None) => return Ok(()),
        (None, Some(original)) => original,
        (Some(count), previous) => {
            if previous.is_none() {
                let result = devtools::call(
                    view,
                    "Runtime.evaluate",
                    json!({"expression":"navigator.hardwareConcurrency",
                    "returnByValue":true}),
                )
                .await
                .map_err(|_| BrowserError::Unavailable)?;
                let original = result["result"]["value"]
                    .as_u64()
                    .ok_or(BrowserError::Unavailable)?;
                let mut originals = state.0.lock().map_err(|_| BrowserError::Unavailable)?;
                originals.retain(|label, _| view.app_handle().get_webview(label).is_some());
                originals.insert(view.label().into(), original);
            }
            count.into()
        }
    };
    call(
        view,
        "Emulation.setHardwareConcurrencyOverride",
        json!({"hardwareConcurrency": count}),
    )
    .await
}

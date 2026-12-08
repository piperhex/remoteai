use super::{BrowserError, Result};
use crate::provider_browser::automation::devtools;
use crate::provider_browser::inspector::{DevicePreset, DeviceViewport};
use crate::provider_browser::user_agents::environment::Viewport;
use serde_json::{json, Value};
use tauri::{Manager, Webview};

#[derive(Clone, Copy, Default)]
struct Settings {
    preset: Option<DevicePreset>,
    viewport: Option<DeviceViewport>,
}

#[derive(Default)]
pub(super) struct DeviceMode {
    applied: Settings,
    needs_restore: bool,
    chrome_version: Option<String>,
}

impl DeviceMode {
    pub(super) fn mobile(&self) -> bool {
        self.applied.preset.is_some()
    }

    pub(super) async fn refresh_identity(&mut self, view: &Webview) -> Result<()> {
        self.apply(view, self.applied, true).await
    }

    async fn identity(&mut self, view: &Webview, preset: Option<DevicePreset>) -> Result<()> {
        use crate::provider_browser::user_agents::{identity, service_workers, tabs, Identity};
        let selection = identity(view.app_handle())?;
        let chrome = matches!(selection, Identity::Chrome);
        let params =
            super::user_agent::parameters(view, preset, &mut self.chrome_version, selection)
                .await?;
        let worker = if chrome {
            let version = self
                .chrome_version
                .as_deref()
                .ok_or(BrowserError::Unavailable)?;
            Some(service_workers::Chrome {
                parameters: params.clone(),
                agents: super::user_agent::chrome_agents(version),
            })
        } else {
            None
        };
        call(view, "Emulation.setUserAgentOverride", params).await?;
        tabs::worker_profile(view)?.apply(view, worker).await
    }

    /// Called on a blocking worker under this tab's session lock, including on native close.
    pub(super) fn update(
        &mut self,
        view: &Webview,
        preset: Option<DevicePreset>,
        viewport: Option<DeviceViewport>,
    ) -> Result<()> {
        let next = Settings { preset, viewport };
        if let Err(error) =
            tauri::async_runtime::block_on(self.apply(view, next, self.needs_restore))
        {
            self.needs_restore =
                tauri::async_runtime::block_on(self.apply(view, self.applied, true)).is_err();
            return Err(error);
        }
        self.applied = next;
        self.needs_restore = false;
        Ok(())
    }

    async fn apply(&mut self, view: &Webview, next: Settings, force: bool) -> Result<()> {
        let mobile = next.preset.is_some();
        if !force && next.preset == self.applied.preset && next.viewport == self.applied.viewport {
            return Ok(());
        }
        let env = super::environment::settings(view)?;
        let device = env.device(mobile);
        if force || next.preset != self.applied.preset {
            super::environment::regional(view, &env, mobile).await?;
            self.identity(view, next.preset).await?;
        }
        if force || self.mobile() != mobile || self.applied.viewport != next.viewport {
            if mobile || device.viewport.is_some() {
                metrics(view, next.viewport, device.viewport.as_ref(), mobile).await?;
            } else {
                call(view, "Emulation.clearDeviceMetricsOverride", json!({})).await?;
            }
        }
        if force || self.mobile() != mobile {
            touch(view, device.touch.unwrap_or(mobile)).await?;
        }
        Ok(())
    }
}

async fn metrics(
    view: &Webview,
    viewport: Option<DeviceViewport>,
    configured: Option<&Viewport>,
    mobile: bool,
) -> Result<()> {
    let (mut width, mut height, scale) =
        viewport.map_or((0, 0, 1.0), |v| (v.width, v.height, v.scale));
    let mut dpr = 0.0;
    if let Some(v) = configured {
        dpr = v.dpr;
        if v.width > 0 && v.height > 0 {
            let rotate = mobile && width > 0 && (width > height) != (v.width > v.height);
            (width, height) = if rotate {
                (v.height, v.width)
            } else {
                (v.width, v.height)
            };
        }
    }
    call(
        view,
        "Emulation.setDeviceMetricsOverride",
        json!({
            "mobile": mobile, "width": width, "height": height, "deviceScaleFactor": dpr,
            "scale": scale, "dontSetVisibleSize": true
        }),
    )
    .await
}

async fn touch(view: &Webview, mobile: bool) -> Result<()> {
    call(
        view,
        "Emulation.setTouchEmulationEnabled",
        json!({ "enabled": mobile }),
    )
    .await?;
    call(
        view,
        "Emulation.setEmitTouchEventsForMouse",
        json!({
            "enabled": mobile, "configuration": "mobile"
        }),
    )
    .await
}

pub(super) async fn call(view: &Webview, method: &'static str, parameters: Value) -> Result<()> {
    let reply = devtools::call(view, method, parameters)
        .await
        .map_err(|_| BrowserError::Unavailable)?;
    if reply.get("error").is_some() {
        return Err(BrowserError::Unavailable);
    }
    Ok(())
}

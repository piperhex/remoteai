//! Match the Chrome profile in existing and newly started website service workers.
use super::{BrowserError, Result};
use crate::provider_browser::automation::devtools;
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use tauri::Webview;
use webview2_com::{
    take_pwstr, CallDevToolsProtocolMethodCompletedHandler,
    DevToolsProtocolEventReceivedEventHandler,
    Microsoft::Web::WebView2::Win32::{ICoreWebView2, ICoreWebView2_11},
};
use windows::core::{w, Interface, HSTRING, PWSTR};

#[derive(Clone, Default)]
pub(in crate::provider_browser) struct Profile(Arc<Mutex<Option<Chrome>>>);

#[derive(Clone, PartialEq)]
pub(in crate::provider_browser) struct Chrome {
    pub parameters: Value,
    pub agents: [String; 2],
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Attachment {
    session_id: String,
    target_info: Target,
    waiting_for_debugger: bool,
}

#[derive(Deserialize)]
struct Target {
    #[serde(rename = "type")]
    kind: String,
    url: String,
}

impl Profile {
    pub(in crate::provider_browser) fn install(
        &self,
        core: &ICoreWebView2,
    ) -> windows::core::Result<()> {
        let profile = self.clone();
        // SAFETY: The tab owns the receiver and delivers its callbacks on the controller's apartment.
        unsafe {
            let receiver = core.GetDevToolsProtocolEventReceiver(w!("Target.attachedToTarget"))?;
            let handler =
                DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |core, args| {
                    let (Some(core), Some(args)) = (core, args) else {
                        return Ok(());
                    };
                    let mut raw = PWSTR::null();
                    args.ParameterObjectAsJson(&mut raw)?;
                    let Ok(worker) = serde_json::from_str::<Attachment>(&take_pwstr(raw)) else {
                        return Ok(());
                    };
                    if worker.target_info.kind == "service_worker" {
                        let url = &worker.target_info.url;
                        let selected = if url.starts_with("https://") || url.starts_with("http://")
                        {
                            profile.0.lock().ok().and_then(|p| p.clone())
                        } else {
                            None
                        };
                        worker.configure(&core.cast()?, selected)?;
                    }
                    Ok(())
                }));
            receiver.add_DevToolsProtocolEventReceived(&handler, &mut 0)
        }
    }

    pub(in crate::provider_browser) async fn apply(
        &self,
        view: &Webview,
        next: Option<Chrome>,
    ) -> Result<()> {
        let was_enabled = {
            let profile = self.0.lock().map_err(|_| BrowserError::Unavailable)?;
            if *profile == next {
                return Ok(());
            }
            profile.is_some()
        };
        // Detaching restores native hints. Reattaching also finds already running workers.
        if was_enabled {
            auto_attach(view, false).await?;
        }
        let enabled = next.is_some();
        *self.0.lock().map_err(|_| BrowserError::Unavailable)? = next;
        if enabled {
            if let Err(error) = auto_attach(view, true).await {
                *self.0.lock().map_err(|_| BrowserError::Unavailable)? = None;
                return Err(error);
            }
        }
        Ok(())
    }
}

async fn auto_attach(view: &Webview, enabled: bool) -> Result<()> {
    let mut params =
        json!({"autoAttach": enabled, "waitForDebuggerOnStart": enabled, "flatten": true});
    if enabled {
        params["filter"] = json!([{"type":"service_worker"}, {"exclude":true}]);
    }
    let reply = devtools::call(view, "Target.setAutoAttach", params)
        .await
        .map_err(|_| BrowserError::Unavailable)?;
    if reply.get("error").is_some() {
        return Err(BrowserError::Unavailable);
    }
    Ok(())
}

impl Attachment {
    fn configure(
        &self,
        core: &ICoreWebView2_11,
        profile: Option<Chrome>,
    ) -> windows::core::Result<()> {
        let session = HSTRING::from(&self.session_id);
        let apply = || {
            let Some(profile) = profile else {
                return Ok(());
            };
            send(
                core,
                &session,
                "Network.setUserAgentOverride",
                profile.parameters,
            )?;
            let expression = format!(
                "({})({})",
                include_str!("service_worker_agent.js"),
                json!(profile.agents)
            );
            send(
                core,
                &session,
                "Runtime.evaluate",
                json!({"expression":expression}),
            )
        };
        // Submit in order. WebView2 may defer completions until the worker is allowed to start.
        let result = apply();
        if self.waiting_for_debugger {
            send(core, &session, "Runtime.runIfWaitingForDebugger", json!({}))?;
        }
        result
    }
}

fn send(
    core: &ICoreWebView2_11,
    session: &HSTRING,
    method: &'static str,
    params: Value,
) -> windows::core::Result<()> {
    let done =
        CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |status, reply| {
            if status.is_err()
                || serde_json::from_str::<Value>(&reply)
                    .is_ok_and(|v| v.get("error").is_some() || v.get("exceptionDetails").is_some())
            {
                eprintln!("Service worker browser identity command failed: {method}");
            }
            status
        }));
    // SAFETY: WebView2 delivers attachments on the owning apartment and retains the completion.
    unsafe {
        core.CallDevToolsProtocolMethodForSession(
            session,
            &HSTRING::from(method),
            &HSTRING::from(params.to_string()),
            &done,
        )
    }
}

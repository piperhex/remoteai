//! Keep WebView2's window.open pending while the browser creates its ordinary managed tab.
use super::super::{
    allowed_url, mappings::BrowserMapping, BrowserError, Result, MAX_BROWSER_URL_BYTES,
};
use std::{cell::RefCell, collections::HashMap, sync::mpsc, time::Duration};
use tauri::{webview::WebviewBuilder, AppHandle, Emitter, Manager, Webview, Wry};
use webview2_com::{
    take_pwstr, Microsoft::Web::WebView2::Win32::*, NewWindowRequestedEventHandler,
    WindowCloseRequestedEventHandler,
};
use windows::core::PWSTR;

const OPEN_TIMEOUT: Duration = Duration::from_secs(15);
const MAX_PENDING: usize = 32;

#[derive(Clone, PartialEq)]
pub(in crate::provider_browser) struct Profile {
    pub mapping: Option<BrowserMapping>,
    pub private: bool,
}

struct Pending {
    environment: ICoreWebView2Environment,
    args: ICoreWebView2NewWindowRequestedEventArgs,
    deferral: ICoreWebView2Deferral,
    profile: Profile,
}

impl Drop for Pending {
    fn drop(&mut self) {
        // SAFETY: Pending and every COM callback using it live on the UI apartment.
        if let Err(error) = unsafe { self.deferral.Complete() } {
            eprintln!("Browser window request completion failed: {error}");
        }
    }
}

thread_local! { static PENDING: RefCell<HashMap<String, Pending>> = RefCell::default(); }

fn take(label: &str) -> Option<Pending> {
    PENDING.with(|entries| entries.borrow_mut().remove(label))
}

pub(super) fn install(
    core: &ICoreWebView2,
    environment: ICoreWebView2Environment,
    target: (AppHandle, String),
    profile: Profile,
) -> windows::core::Result<()> {
    let (app, opener) = target;
    let Some(prefix) = [super::super::LABEL_PREFIX, "conversation-browser-"]
        .into_iter()
        .find(|prefix| {
            opener
                .strip_prefix(prefix)
                .is_some_and(|id| uuid::Uuid::parse_str(id).is_ok())
        })
    else {
        return Ok(());
    };
    let origin = app.config().build.dev_url.as_ref().map(|url| url.origin());
    // SAFETY: The controller owns this handler and WebView2 invokes it on its COM apartment.
    unsafe {
        core.add_NewWindowRequested(
            &NewWindowRequestedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                args.SetHandled(true)?;
                let mut uri = PWSTR::null();
                args.Uri(&mut uri)?;
                let address = take_pwstr(uri);
                let Ok(url) = url::Url::parse(&address) else {
                    return Ok(());
                };
                if address.len() > MAX_BROWSER_URL_BYTES
                    || !(address == "about:blank" || allowed_url(&url, origin.as_ref()))
                    || PENDING.with(|entries| entries.borrow().len() >= MAX_PENDING)
                {
                    return Ok(());
                }
                let id = uuid::Uuid::new_v4();
                let label = format!("{prefix}{id}");
                let pending = Pending {
                    environment: environment.clone(),
                    deferral: args.GetDeferral()?,
                    args,
                    profile: profile.clone(),
                };
                PENDING.with(|entries| entries.borrow_mut().insert(label.clone(), pending));
                let event = serde_json::json!({"url":address,"popup":true,"popupId":id});
                if let Err(error) = app.emit_to("main", &opener, event) {
                    drop(take(&label));
                    eprintln!("Browser popup tab notification failed: {error}");
                } else {
                    expire(app.clone(), label);
                }
                Ok(())
            })),
            &mut 0,
        )
    }
}

fn expire(app: AppHandle, label: String) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(OPEN_TIMEOUT).await;
        // A closed or reloaded opener may never acknowledge the new tab.
        let _ = app.run_on_main_thread(move || drop(take(&label)));
    });
}

pub(in crate::provider_browser) struct Attachment {
    app: AppHandle,
    label: String,
}

impl Drop for Attachment {
    fn drop(&mut self) {
        // Creation or configuration can fail before the new tab reaches SetNewWindow.
        let label = self.label.clone();
        let _ = self.app.run_on_main_thread(move || drop(take(&label)));
    }
}

type Builder = WebviewBuilder<Wry>;

pub(in crate::provider_browser) fn prepare(
    owner: &Webview,
    label: &str,
    builder: Builder,
    profile: Profile,
) -> Result<(Builder, Option<Attachment>)> {
    let (send, receive) = mpsc::sync_channel(1);
    let (app, label) = (owner.app_handle().clone(), label.to_owned());
    owner
        .run_on_main_thread(move || {
            let environment = PENDING.with(|entries| {
                entries
                    .borrow()
                    .get(&label)
                    .filter(|entry| entry.profile == profile)
                    .map(|entry| entry.environment.clone())
            });
            let prepared = match environment {
                Some(environment) => (
                    builder.with_environment(environment),
                    Some(Attachment { app, label }),
                ),
                None => {
                    // A different mapping or private profile needs its own independent tab.
                    drop(take(&label));
                    (builder, None)
                }
            };
            let _ = send.send(prepared);
        })
        .map_err(|_| BrowserError::Unavailable)?;
    receive
        .recv_timeout(OPEN_TIMEOUT)
        .map_err(|_| BrowserError::Unavailable)
}

impl Attachment {
    pub(in crate::provider_browser) fn attach(self, view: &Webview) -> Result<()> {
        let (send, receive) = mpsc::sync_channel(1);
        let label = self.label.clone();
        let app = self.app.clone();
        view.with_webview(move |view| {
            let result = (|| -> windows::core::Result<()> {
                let pending = take(&label).ok_or(windows::Win32::Foundation::E_ABORT)?;
                // SAFETY: All browser policies are installed on this apartment before SetNewWindow
                // delivers the original navigation or form submission to the configured tab.
                unsafe {
                    let core = view.controller().CoreWebView2()?;
                    core.add_WindowCloseRequested(
                        &WindowCloseRequestedEventHandler::create(Box::new(move |_, _| {
                            let _ = app.emit_to(
                                "main",
                                &label,
                                serde_json::json!({"closeRequested":true}),
                            );
                            Ok(())
                        })),
                        &mut 0,
                    )?;
                    pending.args.SetNewWindow(&core)
                }
            })();
            let _ = send.send(result);
        })
        .map_err(|_| BrowserError::Unavailable)?;
        receive
            .recv_timeout(OPEN_TIMEOUT)
            .map_err(|_| BrowserError::Unavailable)?
            .map_err(|error| {
                eprintln!("Browser popup attachment failed: {error}");
                BrowserError::Unavailable
            })
    }
}

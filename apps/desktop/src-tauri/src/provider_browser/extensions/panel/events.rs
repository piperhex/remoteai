use super::{page::Page, Error, Result};
use std::{cell::Cell, rc::Rc, sync::mpsc, time::Duration};
use tauri::{AppHandle, Manager, Webview};
use url::Url;
use webview2_com::{
    take_pwstr, AcceleratorKeyPressedEventHandler, DocumentTitleChangedEventHandler,
    FocusChangedEventHandler, Microsoft::Web::WebView2::Win32::*, SourceChangedEventHandler,
    WindowCloseRequestedEventHandler,
};
use windows::core::PWSTR;
use windows_sys::Win32::UI::{
    Input::KeyboardAndMouse::VK_ESCAPE, WindowsAndMessaging::GetForegroundWindow,
};

pub(super) fn install(view: &Webview, session: &str, page: &Page) -> Result<()> {
    if !page.options && !page.is_popup() {
        return Ok(());
    }
    let options = page.options.then(|| page.address.clone());
    let (app, session) = (view.app_handle().clone(), session.to_owned());
    let (send, receive) = mpsc::sync_channel(1);
    view.with_webview(move |native| {
        let controller = native.controller();
        let result = match options {
            Some(address) => register_options(&controller, app, session, address),
            None => register_popup(&controller, app, session),
        };
        if send.send(result).is_err() {
            eprintln!("Browser surface setup receiver closed");
        }
    })
    .map_err(|_| Error::Engine)?;
    receive
        .recv_timeout(Duration::from_secs(10))
        .map_err(|_| Error::Engine)?
        .map_err(|_| Error::Engine)
}

fn location(
    app: &AppHandle,
    id: &str,
    declared: &Url,
    core: &ICoreWebView2,
) -> windows::core::Result<()> {
    // SAFETY: The callback runs on this controller's COM apartment; take_pwstr consumes the returned allocation.
    let source = unsafe {
        let mut value = PWSTR::null();
        core.Source(&mut value)?;
        take_pwstr(value)
    };
    if Url::parse(&source).is_ok_and(|url| {
        declared
            .host_str()
            .is_some_and(|id| super::super::options::owns(id, &url))
    }) {
        // SAFETY: Same live controller and owned COM string as Source above.
        let title = unsafe {
            let mut value = PWSTR::null();
            core.DocumentTitle(&mut value)?;
            take_pwstr(value)
        };
        crate::codex_gui::web::publish(
            app,
            "codex-gui-event",
            serde_json::json!({
                "method":"browser/extensionOptionsLocation","params":{"session":id,"url":source,"title":title}
            }),
        );
    }
    Ok(())
}

fn register_options(
    controller: &ICoreWebView2Controller,
    app: AppHandle,
    id: String,
    declared: Url,
) -> windows::core::Result<()> {
    // SAFETY: WebView2 retains this handler and invokes it on the owning apartment until the view closes.
    unsafe {
        let core = controller.CoreWebView2()?;
        let mut token = 0;
        let update = move |core: &ICoreWebView2| location(&app, &id, &declared, core);
        let title = update.clone();
        update(&core)?;
        core.add_DocumentTitleChanged(
            &DocumentTitleChangedEventHandler::create(Box::new(move |sender, _| {
                if let Some(core) = sender {
                    title(&core)?;
                }
                Ok(())
            })),
            &mut token,
        )?;
        core.add_SourceChanged(
            &SourceChangedEventHandler::create(Box::new(move |sender, _| {
                if let Some(core) = sender {
                    update(&core)?;
                }
                Ok(())
            })),
            &mut token,
        )
    }
}

fn register_popup(
    controller: &ICoreWebView2Controller,
    app: AppHandle,
    session: String,
) -> windows::core::Result<()> {
    let dismiss = move || {
        crate::codex_gui::web::publish(
            &app,
            "codex-gui-event",
            serde_json::json!({
                "method":"browser/extensionPopupClosed","params":{"session":session}
            }),
        )
    };
    let on_close = dismiss.clone();
    // SAFETY: These registrations and their callbacks execute on the controller's COM apartment.
    unsafe {
        let mut token = 0;
        controller.CoreWebView2()?.add_WindowCloseRequested(
            &WindowCloseRequestedEventHandler::create(Box::new(move |_, _| {
                on_close();
                Ok(())
            })),
            &mut token,
        )?;
        controller.add_AcceleratorKeyPressed(
            &AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else {
                    return Ok(());
                };
                let mut key = 0;
                let mut kind = COREWEBVIEW2_KEY_EVENT_KIND_KEY_UP;
                args.VirtualKey(&mut key)?;
                args.KeyEventKind(&mut kind)?;
                if key == u32::from(VK_ESCAPE) && kind == COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN {
                    args.SetHandled(true)?;
                    dismiss();
                }
                Ok(())
            })),
            &mut token,
        )
    }
}

/// Register only for a visible local popup. WebView2 moves focus between its child controllers
/// during layout, including offscreen remote surfaces. The host document handles clicks inside
/// the same window, while a genuine foreground-window change dismisses the native popup here.
pub(super) fn local_focus(view: &Webview, session: &str) -> Result<()> {
    let main = view.window().hwnd().map_err(|_| Error::Engine)?.0 as usize;
    let (app, session) = (view.app_handle().clone(), session.to_owned());
    let (send, recv) = mpsc::sync_channel(1);
    view.with_webview(move |native| {
        let foreground = || unsafe { GetForegroundWindow() as usize };
        let armed = Rc::new(Cell::new(false));
        let got = armed.clone();
        let controller = native.controller();
        // SAFETY: Both focus callbacks are confined to this apartment. HWNDs are only compared.
        let result = unsafe {
            let mut token = 0;
            controller
                .add_GotFocus(
                    &FocusChangedEventHandler::create(Box::new(move |_, _| {
                        got.set(foreground() == main);
                        Ok(())
                    })),
                    &mut token,
                )
                .and_then(|()| {
                    controller.add_LostFocus(
                &FocusChangedEventHandler::create(Box::new(move |_,_| {
                    let now = foreground();
                    if armed.replace(false) && now != 0 && now != main {
                        crate::codex_gui::web::publish(&app, "codex-gui-event", serde_json::json!({
                            "method":"browser/extensionPopupClosed","params":{"session":session}
                        }));
                    }
                    Ok(())
                })), &mut token)
                })
        };
        if send.send(result).is_err() {
            eprintln!("Browser popup focus listener receiver closed");
        }
    })
    .map_err(|_| Error::Engine)?;
    recv.recv_timeout(Duration::from_secs(10))
        .map_err(|_| Error::Engine)?
        .map_err(|_| Error::Engine)
}

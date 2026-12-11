//! Return the original native command ID to preserve Inspect's exact node, including iframe content.
mod deferred;
#[cfg(test)]
pub(crate) mod fixture;
mod popup;
mod position;
mod touch;
use crate::provider_browser::annotation::{self, Binding, MenuAction};
use tauri::{Emitter, Manager};
use webview2_com::{
    AcceleratorKeyPressedEventHandler, ContextMenuRequestedEventHandler,
    Microsoft::Web::WebView2::Win32::*,
};
use windows::core::Interface;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetKeyState, VK_CONTROL, VK_F12, VK_LWIN, VK_MENU, VK_RWIN, VK_SHIFT,
};

pub(super) fn install(
    core: &ICoreWebView2,
    controller: &ICoreWebView2Controller,
    app: tauri::AppHandle,
    label: String,
) -> windows::core::Result<()> {
    let target = (app.clone(), label.clone());
    let menu_controller = controller.clone();
    // SAFETY: Registration and both event callbacks run on the owning COM apartment.
    unsafe {
        let mut token = 0;
        core.cast::<ICoreWebView2_11>()?.add_ContextMenuRequested(
            &ContextMenuRequestedEventHandler::create(Box::new(move |core, args| {
                if let (Some(core), Some(args)) = (core, args) {
                    if let Err(error) =
                        deferred::schedule(core, args, &menu_controller, target.clone())
                    {
                        eprintln!("Browser context menu failed: {error}");
                    }
                }
                Ok(())
            })),
            &mut token,
        )?;
    }
    touch::install(core, app.clone(), label.clone())?;
    install_shortcuts(controller, app, label)
}

fn context_menu(
    core: &ICoreWebView2,
    args: &ICoreWebView2ContextMenuRequestedEventArgs,
    target: &(tauri::AppHandle, String),
    point: windows_sys::Win32::Foundation::POINT,
) -> windows::core::Result<Option<(Binding, MenuAction)>> {
    let Some(view) = target.0.get_webview(&target.1) else {
        return Ok(None);
    };
    let owner = view
        .window()
        .hwnd()
        .map_err(|_| windows::core::Error::from_win32())?;
    // SAFETY: Dispatch the selected original command after closing the native popup. Windows
    // supplies keyboard navigation and touch-invoked menu interaction; no Rust locks are held.
    unsafe {
        let mut menu = popup::Menu::read(&args.MenuItems()?)?;
        let binding = annotation::current(&target.1);
        let actions = match &binding {
            Some(binding) => add_page_actions(&mut menu, binding, selected_text(args))?,
            None => Vec::new(),
        };
        let selection = menu.show(owner.0, point)?;
        args.SetHandled(true)?;
        if selection == 0 {
            return Ok(None);
        }
        if let Some((_, action)) = actions.into_iter().find(|(id, _)| *id == selection) {
            return Ok(binding.map(|binding| (binding, action)));
        }
        if Some(selection) == menu.inspect {
            let mut process = 0;
            core.BrowserProcessId(&mut process)?;
            let discovery = super::native::Discovery::new(process);
            args.SetSelectedCommandId(selection as i32)?;
            super::launch(target.0.clone(), target.1.clone(), Some(discovery));
        } else {
            args.SetSelectedCommandId(selection as i32)?;
        }
    }
    Ok(None)
}

fn add_page_actions(
    menu: &mut popup::Menu,
    binding: &Binding,
    text: Option<String>,
) -> windows::core::Result<Vec<(u32, MenuAction)>> {
    let mut actions = Vec::new();
    // Insert relative to the original WebView2 commands before prepending the chat actions.
    let search = match (&binding.search_label, &text) {
        (Some([prefix, suffix]), Some(text)) => {
            let preview = selection_preview(text);
            Some(menu.insert_search(&format!("{prefix}{preview}{suffix}"))?)
        }
        _ => None,
    };
    let annotate = menu.prepend_item(&binding.label, binding.enabled, true)?;
    actions.push((annotate, MenuAction::Annotate));
    if let Some(label) = &binding.reference_label {
        let reference = menu.prepend_item(label, binding.can_reference, false)?;
        actions.push((reference, MenuAction::Reference));
    }
    if let (Some(label), Some(text)) = (&binding.selection_label, &text) {
        let quote = menu.prepend_item(label, binding.can_reference, false)?;
        actions.push((
            quote,
            MenuAction::Selection(text.chars().take(16_001).collect()),
        ));
    }
    if let Some((search, text)) = search.zip(text) {
        actions.push((search, MenuAction::Search(text)));
    }
    Ok(actions)
}

fn selected_text(args: &ICoreWebView2ContextMenuRequestedEventArgs) -> Option<String> {
    // Read the selection from the actual context target, including a selected run inside a child frame.
    unsafe {
        let target = args.ContextMenuTarget().ok()?;
        let mut selected = windows::core::BOOL::default();
        target.HasSelection(&mut selected).ok()?;
        if !selected.as_bool() {
            return None;
        }
        let mut raw = windows::core::PWSTR::null();
        target.SelectionText(&mut raw).ok()?;
        let text = webview2_com::take_pwstr(raw);
        (!text.trim().is_empty()).then_some(text)
    }
}

fn selection_preview(text: &str) -> String {
    const MAX_PREVIEW_CHARS: usize = 32;
    let mut chars = text
        .split(|c: char| c.is_whitespace() || c.is_control())
        .filter(|word| !word.is_empty())
        .flat_map(|word| std::iter::once(' ').chain(word.chars()))
        .skip(1);
    let mut preview: String = chars.by_ref().take(MAX_PREVIEW_CHARS).collect();
    if chars.next().is_some() {
        preview.push('…');
    }
    preview
}

fn install_shortcuts(
    controller: &ICoreWebView2Controller,
    app: tauri::AppHandle,
    label: String,
) -> windows::core::Result<()> {
    // SAFETY: WebView2 calls this handler on the controller's COM apartment.
    unsafe {
        let mut token = 0;
        controller.add_AcceleratorKeyPressed(
            &AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else {
                    return Ok(());
                };
                let mut key = 0;
                let mut kind = COREWEBVIEW2_KEY_EVENT_KIND_KEY_UP;
                args.VirtualKey(&mut key)?;
                args.KeyEventKind(&mut kind)?;
                if key == b'W' as u32 && kind == COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN
                    && GetKeyState(VK_CONTROL as i32) < 0
                    && [VK_SHIFT, VK_MENU, VK_LWIN, VK_RWIN].iter().all(|k| GetKeyState(*k as i32) >= 0)
                {
                    if let Some(binding) = annotation::current(&label) {
                        let mut status = COREWEBVIEW2_PHYSICAL_KEY_STATUS::default();
                        args.PhysicalKeyStatus(&mut status)?;
                        args.SetHandled(true)?;
                        if !status.WasKeyDown.as_bool() {
                            let _ = app.emit_to("main", "browser-annotation-requested",
                                serde_json::json!({"label":label,"token":binding.token,"action":"close"}));
                        }
                    }
                    return Ok(());
                }
                let shortcut = key == VK_F12 as u32
                    || (key == b'I' as u32
                        && GetKeyState(VK_CONTROL as i32) < 0
                        && GetKeyState(VK_SHIFT as i32) < 0);
                if shortcut && kind == COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN {
                    args.SetHandled(true)?;
                    super::launch(app.clone(), label.clone(), None);
                }
                Ok(())
            })),
            &mut token,
        )?;
    }
    Ok(())
}

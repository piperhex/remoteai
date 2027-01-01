use super::*;
use std::{ptr::null_mut, thread};

struct Window(HWND);

impl Window {
    fn new(owner: HWND) -> Self {
        Self::with_class(owner, "STATIC")
    }

    fn with_class(owner: HWND, class: &str) -> Self {
        let class: Vec<_> = class.encode_utf16().chain([0]).collect();
        // SAFETY: Offscreen, non-activating test windows belong to this test thread.
        let hwnd = unsafe {
            CreateWindowExW(
                WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW,
                class.as_ptr(),
                std::ptr::null(),
                WS_POPUP | WS_VISIBLE,
                -20_000,
                -20_000,
                300,
                200,
                owner,
                null_mut(),
                null_mut(),
                std::ptr::null(),
            )
        };
        assert!(!hwnd.is_null());
        Self(hwnd)
    }

    fn dashboard() -> Self {
        let main = Self::new(null_mut());
        install(main.0).unwrap();
        assert!(WATCH.get().is_none());
        main
    }

    fn enabled(&self) -> bool {
        // SAFETY: Window owns this HWND until Drop.
        unsafe { IsWindowEnabled(self.0) != 0 }
    }

    fn set_enabled(&self, enabled: bool) {
        // SAFETY: Only change the test window on its owning thread.
        unsafe { EnableWindow(self.0, enabled.into()) };
        assert_eq!(self.enabled(), enabled);
    }

    fn tick(&self, periods: u32) {
        check(self.0, Instant::now() + periods * QUIET_PERIOD);
    }
}

impl Drop for Window {
    fn drop(&mut self) {
        // SAFETY: Drop on the creating thread, after any owned windows.
        unsafe { DestroyWindow(self.0) };
    }
}

#[test]
fn real_timer_restores_orphaned_owner_without_touching_another_window() {
    let main = Window::dashboard();
    let other = Window::new(null_mut());
    other.set_enabled(false);
    main.set_enabled(false);
    let dialog = Window::new(main.0);
    assert!(interaction_pending(main.0));
    drop(dialog);
    assert!(!main.enabled());
    let deadline = Instant::now() + QUIET_PERIOD * 5;
    while !main.enabled() && Instant::now() < deadline {
        let mut msg = MSG::default();
        // SAFETY: Dispatch only the test dashboard's timer on the creating thread.
        if unsafe { PeekMessageW(&mut msg, main.0, WM_TIMER, WM_TIMER, PM_REMOVE) } != 0 {
            // SAFETY: The message was just retrieved from this test thread's queue.
            unsafe { DispatchMessageW(&msg) };
        } else {
            thread::sleep(Duration::from_millis(10));
        }
    }
    assert!(main.enabled());
    assert!(!other.enabled());
    assert!(WATCH.get().is_none());
}

#[test]
fn visible_hidden_and_nested_popups_reset_the_quiet_period() {
    let main = Window::dashboard();
    main.set_enabled(false);
    main.tick(1);
    let dialog = Window::new(main.0);
    main.tick(2);
    assert!(!main.enabled());
    dialog.set_enabled(false);
    let nested = Window::new(dialog.0);
    main.tick(3);
    assert!(!main.enabled());
    drop(nested);
    // SAFETY: Hiding a dialog should not imply that a modal operation has ended.
    unsafe { ShowWindow(dialog.0, SW_HIDE) };
    main.tick(4);
    main.tick(5);
    assert!(!main.enabled());
    drop(dialog);
    main.tick(6);
    assert!(!main.enabled());
    main.tick(7);
    assert!(main.enabled());
}

#[test]
fn task_modal_dialog_without_an_owner_protects_an_already_disabled_window() {
    let main = Window::new(null_mut());
    main.set_enabled(false);
    let dialog = Window::with_class(null_mut(), "#32770");
    install(main.0).unwrap();
    main.tick(1);
    main.tick(2);
    assert!(!main.enabled());
    drop(dialog);
    main.tick(3);
    assert!(!main.enabled());
    main.tick(4);
    assert!(main.enabled());
}

#[test]
fn normal_reenable_and_destruction_disarm_pending_and_stale_ticks() {
    let main = Window::dashboard();
    main.set_enabled(false);
    main.tick(1);
    main.set_enabled(true);
    assert!(WATCH.get().is_none());
    main.tick(2);
    main.set_enabled(false);
    main.tick(3);
    assert!(!main.enabled());
    drop(main);
    assert!(WATCH.get().is_none());
}

#[test]
fn direct_style_change_and_restore_after_hiding_are_observed() {
    let main = Window::dashboard();
    // SAFETY: Only the test dashboard's own window style is changed.
    unsafe {
        let style = GetWindowLongW(main.0, GWL_STYLE);
        SetWindowLongW(main.0, GWL_STYLE, style | WS_DISABLED as i32);
    }
    assert!(!main.enabled());
    assert!(matches!(WATCH.get().unwrap().trigger, Trigger::StyleChange));
    // SAFETY: Only show and hide the non-activating offscreen test window.
    unsafe { ShowWindow(main.0, SW_HIDE) };
    main.tick(1);
    assert!(WATCH.get().is_none());
    assert!(!main.enabled());
    // SAFETY: The test owns this HWND and will destroy it on this thread.
    unsafe { ShowWindow(main.0, SW_SHOWNOACTIVATE) };
    assert!(WATCH.get().is_some());
    main.tick(2);
    assert!(!main.enabled());
    main.tick(3);
    assert!(main.enabled());
}

#[test]
#[ignore = "requires a Windows desktop with WebView2 and an isolated test process"]
fn tauri_dashboard_recovers_with_a_live_webview() {
    use crate::main_window::{restore_or_set_default, MainWindowStateCache};
    use tauri::{WebviewUrl, WebviewWindowBuilder};

    let profile = tempfile::tempdir().unwrap();
    let data = profile.path().to_path_buf();
    let mut context = tauri::generate_context!();
    context.config_mut().identifier = "dev.codex.switch.input-recovery-test".into();
    context.config_mut().app.windows.clear();
    let (sender, receiver) = std::sync::mpsc::channel();
    tauri::Builder::default()
        .any_thread()
        .manage(MainWindowStateCache::default())
        .setup(move |app| {
            let url = WebviewUrl::External("about:blank".parse()?);
            let window = WebviewWindowBuilder::new(app, "main", url)
                .visible(false)
                .focused(false)
                .skip_taskbar(true)
                .data_directory(data)
                .build()?;
            restore_or_set_default(app)?;
            window.set_position(tauri::PhysicalPosition::new(-20_000, -20_000))?;
            // SAFETY: Show only this isolated offscreen dashboard without taking focus.
            unsafe { ShowWindow(window.hwnd()?.0, SW_SHOWNOACTIVATE) };
            window.set_enabled(false)?;
            let disabled = !window.is_enabled()?;
            let app = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(QUIET_PERIOD * 4).await;
                sender.send((disabled, window.is_enabled())).unwrap();
                app.exit(0);
            });
            Ok(())
        })
        .build(context)
        .unwrap()
        .run_return(|_, _| {});
    let (disabled, recovered) = receiver.recv().unwrap();
    assert!(disabled);
    assert!(recovered.unwrap());
}

use super::*;
use std::{path::Path, process::Command, time::Duration};
use tauri::{Emitter, Listener};

/// Exercise the real WebView2 pet page, including a one-minute reminder and its 30-second collapse.
#[test]
#[ignore = "requires the desktop Vite server on port 1420 and a Windows desktop session"]
fn optional_window_lifecycle() {
    let mut context = tauri::generate_context!();
    context.config_mut().identifier = "dev.remoteai.test.task-pet".into();
    let main = &mut context.config_mut().app.windows[0];
    main.visible = false;
    main.url = WebviewUrl::External("about:blank".parse().unwrap());
    let guarded_args = Command::new("node")
        .current_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.."))
        .args(["--input-type=module", "-e",
            "import {testBrowserArguments} from './scripts/test-browser.mjs'; console.log(testBrowserArguments().join(' '))"])
        .output().unwrap();
    assert!(guarded_args.status.success());
    let browser_args = main.additional_browser_args.get_or_insert_default();
    browser_args.push(' ');
    browser_args.push_str(std::str::from_utf8(&guarded_args.stdout).unwrap().trim());
    let (finished, result) = std::sync::mpsc::channel();
    tauri::Builder::default()
        .any_thread()
        .invoke_handler(tauri::generate_handler![
            super::focus_task_pet_main,
            super::resize_task_pet_window,
            super::set_task_pet_hit_region,
            super::drag_task_pet_window
        ])
        .setup(move |app| {
            let owner = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let outcome = exercise(&owner).await;
                finished.send(outcome).unwrap();
                owner.exit(0);
            });
            Ok(())
        })
        .build(context)
        .unwrap()
        .run_return(|_, _| {});
    result
        .recv_timeout(Duration::from_secs(3))
        .unwrap()
        .unwrap();
}

async fn exercise(app: &AppHandle) -> Result<(), &'static str> {
    let main = app.get_webview("main").ok_or("main")?;
    attach_browser_tab(&main).map_err(window_error)?;
    if app.get_webview_window(LABEL).is_some() {
        return Err("pet window was loaded before opt-in");
    }
    let (send, ready) = tokio::sync::oneshot::channel();
    main.once("task-pet-ready", move |_| {
        let _closed = send.send(());
    });
    set_task_pet_open(main.clone(), true, Some(200), Some(true)).await?;
    let pet = app.get_webview_window(LABEL).ok_or("missing pet")?;
    tokio::time::timeout(Duration::from_secs(45), ready)
        .await
        .map_err(|_| "frontend timed out")?
        .map_err(|_| "frontend did not report ready")?;
    if !pet.is_visible().map_err(window_error)? {
        return Err("pet is hidden");
    }
    assert_window_dimensions(&pet, Some(200), true)?;
    let origin = pet.outer_position().map_err(window_error)?;
    resize_task_pet_window(pet.clone(), true, Some(200), Some(true)).await?;
    assert_window_dimensions(&pet, Some(200), true)?;
    if pet.outer_position().map_err(window_error)? != origin {
        return Err("opening the task panel moved the pet");
    }
    resize_task_pet_window(pet.clone(), true, Some(250), Some(true)).await?;
    assert_window_dimensions(&pet, Some(250), true)?;
    // Complete direct size checks before the first state event mounts the pet. From then on
    // the renderer applies its saved size whenever panels change or the canvas moves.
    resize_task_pet_window(pet.clone(), false, Some(100), Some(false)).await?;
    assert_window_dimensions(&pet, Some(100), false)?;
    verify_empty_panel_region(app, &pet).await?;
    verify_click(app, &main, &pet).await?;
    verify_reminder_preview(app, &pet).await?;
    set_task_pet_open(main.clone(), false, None, None).await?;
    if app.get_webview_window(LABEL).is_some() {
        return Err("pet window was not released");
    }
    set_task_pet_open(main.clone(), true, None, None).await?;
    if app.get_webview_window(LABEL).is_none() {
        return Err("pet window was not reopened");
    }
    set_task_pet_open(main.clone(), false, None, None).await?;
    set_task_pet_open(main, false, None, None).await?;
    Ok(())
}

async fn verify_empty_panel_region(
    app: &AppHandle,
    pet: &WebviewWindow,
) -> Result<(), &'static str> {
    let (send, measured) = tokio::sync::oneshot::channel();
    app.once("pet-test-panel", move |event| {
        let _ = send.send(event.payload().to_owned());
    });
    app.emit_to(
        LABEL,
        "task-pet-state",
        serde_json::json!({"items": [], "language":"en"}),
    )
    .map_err(window_error)?;
    pet.eval(r#"(() => {
      const measure = () => {
        const button = document.querySelector('.companion-pet-trigger');
        if (!button?.querySelector('[data-status="idle"]')) return requestAnimationFrame(measure);
        const panel = document.querySelector('.companion-pet-panel');
        if (!panel) { button.click(); return requestAnimationFrame(measure); }
        if (!document.documentElement.hasAttribute('data-pet-panel-below')) return requestAnimationFrame(measure);
        const {left, top, width, bottom} = panel.getBoundingClientRect();
        const below = document.documentElement.dataset.petPanelBelow === 'true';
        const points = [left + width / 2, top + 5, below ? bottom + 16 : top - 16];
        window.__TAURI_INTERNALS__.invoke('plugin:event|emit', {
          event: 'pet-test-panel', payload: points.map(n => Math.round(n * devicePixelRatio))
        });
      };
      measure();
    })()"#).map_err(window_error)?;
    let points = tokio::time::timeout(Duration::from_secs(10), measured)
        .await
        .map_err(|_| "panel measurement timed out")?
        .map_err(|_| "missing panel measurement")?;
    verify_panel_region(pet, &points).await?;
    pet.eval("document.querySelector('.companion-pet-panel header button').click()")
        .map_err(window_error)
}

async fn verify_reminder_preview(app: &AppHandle, pet: &WebviewWindow) -> Result<(), &'static str> {
    let (send, measured) = tokio::sync::oneshot::channel();
    app.once("pet-test-preview", move |event| {
        let _closed = send.send(event.payload().to_owned());
    });
    pet.eval(r#"(() => {
      const key = 'remoteai:companion-pet-reminder';
      const previous = [key, key + '-delivery'].map(k => [k, localStorage.getItem(k)]);
      const save = message => {
        localStorage.setItem(key, JSON.stringify({enabled:true, minutes:1, message}));
        window.dispatchEvent(new StorageEvent('storage', {key}));
      };
      const original = '0123456789'.repeat(6);
      const pet = document.querySelector('.companion-pet');
      const watch = new MutationObserver(() => {
        const bell = pet.querySelector('.companion-pet-reminder-bell');
        if (!bell) return;
        watch.disconnect();
        save('edited');
        bell.dispatchEvent(new PointerEvent('pointerover', {bubbles:true, pointerType:'mouse'}));
        requestAnimationFrame(() => {
          const panel = pet.querySelector('.companion-pet-reminder');
          const text = panel?.querySelector('[role="status"]');
          if (text?.textContent !== original) return;
          panel.scrollTop = panel.scrollHeight;
          const {left, width, bottom} = text.getBoundingClientRect();
          const rect = panel.getBoundingClientRect();
          const below = document.documentElement.dataset.petPanelBelow === 'true';
          const points = [left + width / 2, bottom - 4, below ? rect.bottom + 16 : rect.top - 16];
          window.__TAURI_INTERNALS__.invoke('plugin:event|emit', {
            event:'pet-test-preview', payload:points.map(n => Math.round(n * devicePixelRatio))
          });
        });
      });
      watch.observe(pet, {childList:true});
      save(original);
      const restore = () => {
        for (const [k,v] of previous) v === null ? localStorage.removeItem(k) : localStorage.setItem(k,v);
      };
      window.addEventListener('pagehide', restore, {once:true});
      window.addEventListener('pet-test-restore', restore, {once:true});
    })()"#).map_err(window_error)?;
    let result = match tokio::time::timeout(Duration::from_secs(110), measured).await {
        Ok(Ok(points)) => verify_panel_region(pet, &points).await,
        Ok(Err(_)) => Err("missing reminder measurement"),
        Err(_) => Err("reminder preview did not show the original message"),
    };
    pet.eval("window.dispatchEvent(new Event('pet-test-restore'))")
        .map_err(window_error)?;
    result
}

async fn verify_panel_region(pet: &WebviewWindow, points: &str) -> Result<(), &'static str> {
    let [x, inside, outside] = serde_json::from_str::<[i32; 3]>(points).map_err(window_error)?;
    let hwnd = pet.hwnd().map_err(window_error)?.0 as isize;
    tokio::time::timeout(Duration::from_secs(5), async {
        while !panel_region_matches(hwnd, x, inside, outside) {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .map_err(|_| "panel or transparent space has the wrong native hit region")
}

fn panel_region_matches(hwnd: isize, x: i32, inside: i32, outside: i32) -> bool {
    use windows_sys::Win32::Graphics::Gdi::{
        CreateRectRgn, DeleteObject, GetWindowRgn, PtInRegion,
    };
    // SAFETY: GetWindowRgn copies the HWND region into the caller-owned test region.
    unsafe {
        let region = CreateRectRgn(0, 0, 0, 0);
        assert!(!region.is_null());
        let matched = GetWindowRgn(hwnd as _, region) > 0
            && PtInRegion(region, x, inside) != 0
            && PtInRegion(region, x, outside) == 0;
        DeleteObject(region);
        matched
    }
}

fn attach_browser_tab(main: &Webview) -> tauri::Result<()> {
    let tab = crate::webview_windows::child_builder(
        main.app_handle(),
        "browser-tab",
        WebviewUrl::External("about:blank".parse().unwrap()),
    )
    .disable_tauri_bridge();
    main.window()
        .add_child(
            tab,
            tauri::LogicalPosition::new(0., 0.),
            LogicalSize::new(100., 100.),
        )?
        .hide()
}

fn assert_window_dimensions(
    pet: &WebviewWindow,
    size: Option<u16>,
    usage: bool,
) -> Result<(), &'static str> {
    let scale = pet.scale_factor().map_err(window_error)?;
    let compact = dimensions::window_size(size, false, usage)?.to_physical::<u32>(scale);
    let expected = canvas::frame(compact, canvas::inset(scale));
    if pet.inner_size().map_err(window_error)? != expected {
        return Err("unexpected native window dimensions");
    }
    Ok(())
}

async fn verify_click(
    app: &AppHandle,
    main: &Webview,
    pet: &WebviewWindow,
) -> Result<(), &'static str> {
    let (send, opened) = tokio::sync::oneshot::channel();
    main.once("task-pet-open-task", move |event| {
        let _closed = send.send(event.payload().to_string());
    });
    app.emit_to(
        LABEL,
        "task-pet-state",
        serde_json::json!({"items": [{"id":"review","title":"Review","status":"waiting"}], "language":"en"}),
    )
    .map_err(window_error)?;
    pet.eval(
        r#"(() => {
      const click = () => {
        const button = document.querySelector('.companion-pet-trigger');
        if (!button?.querySelector('[data-status="waiting"]')) return requestAnimationFrame(click);
        if (document.querySelector('.companion-pet-panel')) return requestAnimationFrame(click);
        button.click();
      };
      click();
    })()"#,
    )
    .map_err(window_error)?;
    let value = tokio::time::timeout(Duration::from_secs(10), opened)
        .await
        .map_err(|_| "click timed out")?
        .map_err(|_| "missing click")?;
    if serde_json::from_str::<serde_json::Value>(&value).map_err(window_error)?["id"] != "review" {
        return Err("wrong task");
    }
    tokio::time::timeout(Duration::from_secs(5), async {
        while !main.window().is_visible().map_err(window_error)? {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        Ok(())
    })
    .await
    .map_err(|_| "click did not restore the main window")?
}

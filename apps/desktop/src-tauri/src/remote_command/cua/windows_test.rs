//! Opt-in integration check against an installed driver. Never send input to a user's window.
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{ptr::null_mut, sync::mpsc, thread};
use windows_sys::{w, Win32::UI::WindowsAndMessaging::*};

struct Fixture {
    window: usize,
    edit: usize,
    check: usize,
    thread: Option<thread::JoinHandle<()>>,
}

impl Fixture {
    fn open() -> Self {
        let (send, receive) = mpsc::channel();
        let thread = thread::spawn(move || {
            // SAFETY: All three system-class windows belong to this thread and use static strings.
            unsafe {
                let window = CreateWindowExW(
                    WS_EX_TOOLWINDOW,
                    w!("STATIC"),
                    w!("Remote AI CUA Test"),
                    WS_CAPTION | WS_SYSMENU | WS_CLIPCHILDREN,
                    80,
                    80,
                    480,
                    210,
                    null_mut(),
                    null_mut(),
                    null_mut(),
                    std::ptr::null(),
                );
                assert!(!window.is_null());
                let edit = CreateWindowExW(
                    WS_EX_CLIENTEDGE,
                    w!("EDIT"),
                    w!(""),
                    WS_CHILD | WS_VISIBLE | WS_TABSTOP,
                    28,
                    42,
                    400,
                    32,
                    window,
                    null_mut(),
                    null_mut(),
                    std::ptr::null(),
                );
                let check = CreateWindowExW(
                    0,
                    w!("BUTTON"),
                    w!("Confirm input"),
                    WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX as u32,
                    28,
                    86,
                    220,
                    34,
                    window,
                    null_mut(),
                    null_mut(),
                    std::ptr::null(),
                );
                assert!(!edit.is_null() && !check.is_null());
                ShowWindow(window, SW_SHOWNOACTIVATE);
                send.send((window as usize, edit as usize, check as usize))
                    .unwrap();
                let mut msg = MSG::default();
                while IsWindow(window) != 0 && GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
                    TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
            }
        });
        let (window, edit, check) = receive.recv_timeout(Duration::from_secs(5)).unwrap();
        Self {
            window,
            edit,
            check,
            thread: Some(thread),
        }
    }

    fn verify(&self, expected: &str) {
        let mut text = [0_u16; 64];
        // SAFETY: The fixture keeps both controls alive. The buffer length is in UTF-16 units.
        unsafe {
            let n = GetWindowTextW(self.edit as _, text.as_mut_ptr(), text.len() as i32);
            assert_eq!(String::from_utf16_lossy(&text[..n as usize]), expected);
            assert_eq!(SendMessageW(self.check as _, BM_GETCHECK, 0, 0), 1);
        }
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        // SAFETY: Close only our own test window on its owning thread.
        unsafe {
            PostMessageW(self.window as _, WM_CLOSE, 0, 0);
        }
        self.thread.take().unwrap().join().unwrap();
    }
}

fn screenshot(result: &Value, name: &str) {
    let image = result["content"]
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["type"] == "image")
        .unwrap();
    let png = STANDARD.decode(image["data"].as_str().unwrap()).unwrap();
    assert!(png.starts_with(b"\x89PNG"));
    if let Some(dir) = std::env::var_os("CSW_REMOTE_CUA_TEST_SCREENSHOTS") {
        std::fs::write(PathBuf::from(dir).join(name), png).unwrap();
    }
}

#[tokio::test]
#[ignore = "needs an interactive Windows desktop and CSW_HELP_COMPUTER_TEST_HOME"]
async fn inspects_and_operates_only_its_own_window() {
    let mut desktop = Desktop {
        driver: ComputerSession::test_installation(protocol::supported).await,
        view: View::default(),
    };
    let device = Uuid::new_v4();
    let call = |tool: &str, args: Value| {
        Call::parse(json!({"deviceId":device, "tool":tool,"arguments":args})).unwrap()
    };
    let permissions = desktop
        .execute(call("check_permissions", json!({})))
        .await
        .unwrap();
    assert_eq!(permissions["structuredContent"]["elevated"], false);
    let fixture = Fixture::open();
    let pid = std::process::id();
    let window = fixture.window;
    let read = || {
        call(
            "get_window_state",
            json!({"pid":pid, "window_id":window,"tree_format":"elements"}),
        )
    };
    let before = desktop.execute(read()).await.unwrap();
    let state = &before["structuredContent"];
    assert_eq!(state["pid"], pid);
    assert_eq!(state["window_id"], window);
    screenshot(&before, "windows-before.png");
    let token = |role: &str| {
        state["elements"]
            .as_array()
            .unwrap()
            .iter()
            .find(|element| element["role"] == role)
            .unwrap_or_else(|| panic!("Missing {role} in {state}"))["element_token"]
            .clone()
    };
    let text = "Remote AI 42";
    let batch = call(
        "run_steps",
        json!({"pid":pid,"window_id":window,"delivery_mode":"background",
        "steps":[{"tool":"set_value","args":{"element_token":token("Edit"),"value":text}},
            {"tool":"click","args":{"element_token":token("CheckBox")}}],"observe":{}}),
    );
    let reply = desktop.execute(batch).await.unwrap();
    assert_ne!(reply["isError"], true, "{reply}");
    fixture.verify(text);
    screenshot(&desktop.execute(read()).await.unwrap(), "windows-after.png");
    let end = desktop
        .execute(call("end_session", json!({})))
        .await
        .unwrap();
    assert_ne!(end["isError"], true, "{end}");
}

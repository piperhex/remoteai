//! A native dialog can leave its owner disabled even though its message pump still runs.
//! Observe only the dashboard. Never activate it or move focus away from another window.
use std::{
    cell::Cell,
    io,
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, WPARAM},
    System::Threading::GetCurrentThreadId,
    UI::{
        Input::KeyboardAndMouse::{EnableWindow, IsWindowEnabled},
        Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
        WindowsAndMessaging::*,
    },
};

#[cfg(test)]
mod tests;

const WATCH_ID: usize = 0x5241_4945;
const CHECK_MS: u32 = 2_000;
const QUIET_PERIOD: Duration = Duration::from_millis(CHECK_MS as u64);
const DIALOG_CLASS_ATOM: u16 = 32770;

#[derive(Clone, Copy, Debug)]
enum Trigger {
    EnableMessage,
    StyleChange,
    AlreadyDisabled,
}

#[derive(Clone, Copy)]
struct Watch {
    trigger: Trigger,
    sent: bool,
    started: Instant,
    clear_since: Option<Instant>,
    saw_blocker: bool,
}

impl Watch {
    fn ready(&mut self, now: Instant, blocked: bool) -> bool {
        if blocked {
            self.saw_blocker = true;
            self.clear_since = None;
            return false;
        }
        let since = self.clear_since.get_or_insert(now);
        now.duration_since(*since) >= QUIET_PERIOD
    }
}

// There is exactly one main window on the UI thread. Copy the state out before any
// call that can dispatch a nested WM_ENABLE or WM_NCDESTROY.
thread_local! {
    static WATCH: Cell<Option<Watch>> = const { Cell::new(None) };
}

/// Called once from desktop setup on the thread that created the main HWND.
pub(super) fn install(hwnd: HWND) -> io::Result<()> {
    // SAFETY: The live main window belongs to this UI thread. No borrowed data is retained.
    if unsafe { SetWindowSubclass(hwnd, Some(subclass), WATCH_ID, 0) } == 0 {
        return Err(io::Error::last_os_error());
    }
    observe(hwnd, Trigger::AlreadyDisabled);
    Ok(())
}

unsafe extern "system" fn subclass(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _: usize,
    _: usize,
) -> LRESULT {
    match message {
        WM_ENABLE => observe(hwnd, Trigger::EnableMessage),
        WM_STYLECHANGED if wparam as i32 == GWL_STYLE => observe(hwnd, Trigger::StyleChange),
        WM_SHOWWINDOW if wparam != 0 => observe(hwnd, Trigger::AlreadyDisabled),
        WM_SIZE if wparam != SIZE_MINIMIZED as usize => observe(hwnd, Trigger::AlreadyDisabled),
        WM_TIMER if wparam == WATCH_ID && lparam == 0 => {
            check(hwnd, Instant::now());
            return 0;
        }
        WM_NCDESTROY => {
            stop(hwnd);
            // SAFETY: Remove only this subclass while its HWND is still valid.
            unsafe { RemoveWindowSubclass(hwnd, Some(subclass), WATCH_ID) };
        }
        _ => {}
    }
    // SAFETY: Forward the original arguments on the window's own thread.
    unsafe { DefSubclassProc(hwnd, message, wparam, lparam) }
}

fn observe(hwnd: HWND, trigger: Trigger) {
    // SAFETY: The subclass and setup both run on the owning thread. Check the actual
    // state, including for style changes unrelated to WS_DISABLED.
    unsafe {
        if IsWindowEnabled(hwnd) != 0 {
            stop(hwnd);
            return;
        }
        if WATCH.get().is_some() {
            return;
        }
        if SetTimer(hwnd, WATCH_ID, CHECK_MS, None) == 0 {
            eprintln!(
                "Could not schedule main window input check: {}",
                io::Error::last_os_error()
            );
            return;
        }
        WATCH.set(Some(Watch {
            trigger,
            sent: InSendMessageEx(std::ptr::null()) != 0,
            started: Instant::now(),
            clear_since: None,
            saw_blocker: false,
        }));
    }
}

fn stop(hwnd: HWND) {
    if WATCH.take().is_some() {
        // SAFETY: This HWND owns the timer. A previously queued tick will find no watch.
        unsafe { KillTimer(hwnd, WATCH_ID) };
    }
}

fn check(hwnd: HWND, now: Instant) {
    let Some(mut watch) = WATCH.get() else {
        return;
    };
    // SAFETY: The timer belongs to this live main HWND. Showing or restoring it
    // will resume observation if it is still disabled.
    if unsafe { IsWindowEnabled(hwnd) != 0 || IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 } {
        stop(hwnd);
        return;
    }
    if !watch.ready(now, interaction_pending(hwnd)) {
        WATCH.set(Some(watch));
        return;
    }
    stop(hwnd);
    // SAFETY: Only re-enable the observed main window after consecutive clear checks.
    // EnableWindow dispatches WM_ENABLE synchronously, so no state is borrowed here.
    if unsafe { EnableWindow(hwnd, 1) } != 0 {
        crate::error_logs::record_codex_error(&format!(
            "Windows main window input restored after {} ms (trigger={:?}, sent={}, saw_blocker={})",
            now.duration_since(watch.started).as_millis(), watch.trigger, watch.sent, watch.saw_blocker,
        ));
    }
}

fn interaction_pending(hwnd: HWND) -> bool {
    let mut gui = GUITHREADINFO {
        cbSize: size_of::<GUITHREADINFO>() as u32,
        ..Default::default()
    };
    // SAFETY: Read only this UI thread's state. No messages are sent to other windows.
    // Enumeration stops on a blocker and any failure also defers recovery.
    unsafe {
        let popup = GetWindow(hwnd, GW_ENABLEDPOPUP);
        if !popup.is_null() && popup != hwnd {
            return true;
        }
        GetGUIThreadInfo(GetCurrentThreadId(), &mut gui) == 0
            || gui.flags & !GUI_CARETBLINKING != 0
            || !gui.hwndCapture.is_null()
            || !gui.hwndMenuOwner.is_null()
            || !gui.hwndMoveSize.is_null()
            || EnumWindows(Some(allow_window), hwnd as LPARAM) == 0
    }
}

unsafe extern "system" fn allow_window(other: HWND, owner: LPARAM) -> i32 {
    let main = owner as HWND;
    // SAFETY: EnumWindows supplies top-level handles. Read only ownership, visibility
    // and class, including nested dialogs on other threads or in browser processes.
    unsafe {
        if other == main {
            return 1;
        }
        // A task-modal message box can disable this thread's windows without
        // setting an owner. Never undo its input restriction.
        if GetAncestor(other, GA_ROOTOWNER) != main {
            let task_dialog = GetWindowThreadProcessId(other, std::ptr::null_mut())
                == GetCurrentThreadId()
                && GetClassWord(other, GCW_ATOM) == DIALOG_CLASS_ATOM;
            return i32::from(!task_dialog);
        }
        if IsWindowVisible(other) != 0 {
            return 0;
        }
        // Keep hidden dialogs protected too. Only these non-modal helpers normally
        // stay attached for the lifetime of the dashboard and its WebViews.
        let mut class = [0u16; 64];
        let len = GetClassNameW(other, class.as_mut_ptr(), class.len() as i32) as usize;
        let helper = ["IME", "MSCTFIME UI", "RemoteAIBrowserPopup"]
            .iter()
            .any(|name| class[..len].iter().copied().eq(name.encode_utf16()));
        i32::from(helper)
    }
}

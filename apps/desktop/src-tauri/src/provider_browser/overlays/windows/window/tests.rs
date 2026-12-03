use super::*;

struct Owner {
    hwnd: HWND,
}

impl Owner {
    fn new() -> Self {
        // SAFETY: This offscreen test window lives on the test thread and has no callback data.
        let hwnd = unsafe {
            CreateWindowExW(
                WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW,
                windows_sys::w!("STATIC"),
                std::ptr::null(),
                WS_POPUP | WS_VISIBLE,
                -20_000,
                -20_000,
                400,
                300,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null(),
            )
        };
        assert!(!hwnd.is_null());
        Self { hwnd: HWND(hwnd) }
    }
}

impl Drop for Owner {
    fn drop(&mut self) {
        // SAFETY: All owned popups have been dropped on this thread first.
        unsafe { DestroyWindow(self.hwnd.0) };
    }
}

fn hit_region(popup: &Popup) -> i32 {
    // SAFETY: GetWindowRgn copies the popup's current region into a separately owned region.
    unsafe {
        let region = CreateRectRgn(0, 0, 0, 0);
        assert!(!region.is_null());
        let kind = GetWindowRgn(popup.hwnd.0, region);
        DeleteObject(region);
        kind
    }
}

#[test]
fn restoring_owned_popups_does_not_revive_a_dismissed_input_region() {
    let owner = Owner::new();
    let popup = Popup::create(owner.hwnd).unwrap();
    let dialog = Placement {
        regions: vec![Region {
            x: 0.0,
            y: 0.0,
            width: 400.0,
            height: 300.0,
        }],
        scale: 1.0,
    };
    let closed = Placement {
        regions: Vec::new(),
        scale: 1.0,
    };
    assert_eq!(hit_region(&popup), NULLREGION);
    popup.place(&dialog).unwrap();
    assert_eq!(hit_region(&popup), SIMPLEREGION);
    // SAFETY: Windows hides/restores only popups owned by this offscreen test window.
    assert_ne!(unsafe { ShowOwnedPopups(owner.hwnd.0, 0) }, 0);
    popup.place(&closed).unwrap();
    // SAFETY: Restore the same owner's popups after the application has dismissed the dialog.
    assert_ne!(unsafe { ShowOwnedPopups(owner.hwnd.0, 1) }, 0);
    assert_eq!(hit_region(&popup), NULLREGION);
    popup.place(&dialog).unwrap();
    assert_eq!(hit_region(&popup), SIMPLEREGION);
}

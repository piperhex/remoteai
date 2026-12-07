use std::io;
use tauri::{Runtime, WebviewWindow};
use windows_sys::Win32::Graphics::Gdi::{
    CombineRgn, CreateRectRgn, DeleteObject, SetWindowRgn, RGN_OR,
};

// Both rectangles use physical pixels relative to the undecorated WebView.
pub(super) fn apply<R: Runtime>(
    window: &WebviewWindow<R>,
    [left, top, right, bottom]: [i32; 4],
    panel: Option<[i32; 4]>,
) -> tauri::Result<()> {
    let hwnd = window.hwnd()?.0;
    // SAFETY: Windows owns the combined region after SetWindowRgn succeeds.
    // Temporary regions and failed transfers are released here.
    unsafe {
        let region = CreateRectRgn(left, top, right, bottom);
        if region.is_null() {
            return Err(io::Error::last_os_error().into());
        }
        if let Some([left, top, right, bottom]) = panel {
            let part = CreateRectRgn(left, top, right, bottom);
            if part.is_null() || CombineRgn(region, region, part, RGN_OR) == 0 {
                let error = io::Error::last_os_error();
                if !part.is_null() {
                    DeleteObject(part);
                }
                DeleteObject(region);
                return Err(error.into());
            }
            DeleteObject(part);
        }
        if SetWindowRgn(hwnd, region, 1) == 0 {
            let error = io::Error::last_os_error();
            DeleteObject(region);
            return Err(error.into());
        }
    }
    Ok(())
}

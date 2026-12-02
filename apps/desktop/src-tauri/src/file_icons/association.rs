//! Recover the default application's artwork when Explorer supplies a blank document icon.
use std::{ffi::OsString, mem::size_of, os::windows::ffi::OsStringExt, path::PathBuf};
use windows_sys::Win32::UI::Shell::{
    AssocQueryStringW, SHGetStockIconInfo, ASSOCF_INIT_IGNOREUNKNOWN, ASSOCSTR_EXECUTABLE,
    SHGSI_SYSICONINDEX, SHSTOCKICONINFO, SIID_DOCNOASSOC,
};

pub(super) fn is_unassociated(index: i32) -> bool {
    let mut stock = SHSTOCKICONINFO {
        cbSize: size_of::<SHSTOCKICONINFO>() as u32,
        ..Default::default()
    };
    // SAFETY: The struct is initialized to its required size. This lookup returns only an index.
    unsafe {
        SHGetStockIconInfo(SIID_DOCNOASSOC, SHGSI_SYSICONINDEX, &mut stock) == 0
            && stock.iSysImageIndex == index
    }
}

pub(super) fn executable(extension: &str) -> Option<PathBuf> {
    let association: Vec<_> = format!(".{extension}")
        .encode_utf16()
        .chain(Some(0))
        .collect();
    let mut buffer = vec![0; 32_768]; // Maximum Windows path length, including the terminator.
    let mut length = buffer.len() as u32;
    // SAFETY: Both inputs are terminated and the output length matches the writable UTF-16 buffer.
    let result = unsafe {
        AssocQueryStringW(
            ASSOCF_INIT_IGNOREUNKNOWN,
            ASSOCSTR_EXECUTABLE,
            association.as_ptr(),
            windows_sys::w!("open"),
            buffer.as_mut_ptr(),
            &mut length,
        )
    };
    if result != 0 {
        return None;
    }
    let path = PathBuf::from(OsString::from_wide(
        &buffer[..buffer.iter().position(|&ch| ch == 0)?],
    ));
    let name = path.file_name()?.to_str()?;
    // Shell intermediaries and network handlers do not identify a local application for this file.
    if !path.is_absolute()
        || path.to_string_lossy().starts_with(r"\\")
        || ["OpenWith.exe", "rundll32.exe", "ApplicationFrameHost.exe"]
            .iter()
            .any(|app| name.eq_ignore_ascii_case(app))
    {
        return None;
    }
    Some(path)
}

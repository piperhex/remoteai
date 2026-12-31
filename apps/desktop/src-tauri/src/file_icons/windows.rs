//! Render Shell icons to small transparent PNGs on a blocking worker.
use crate::windows_icon::Surface;
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{
    mem::size_of,
    os::windows::ffi::OsStrExt,
    path::{Path, PathBuf},
    ptr,
};
use windows::{
    core::HSTRING,
    Management::Deployment::PackageManager,
    Win32::{
        Foundation::RPC_E_CHANGED_MODE,
        System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED},
    },
};
use windows_sys::Win32::UI::{
    Shell::{SHGetFileInfoW, SHFILEINFOW, SHGFI_ICON, SHGFI_LARGEICON, SHGFI_USEFILEATTRIBUTES},
    WindowsAndMessaging::{DestroyIcon, PrivateExtractIconsW, HICON},
};

const ICON_SIZE: i32 = 32;

struct Apartment(bool);
impl Apartment {
    fn enter() -> Option<Self> {
        // SAFETY: Initialize WinRT/COM for this worker; an existing apartment remains usable.
        match unsafe { RoInitialize(RO_INIT_MULTITHREADED) } {
            Ok(()) => Some(Self(true)),
            Err(error) if error.code() == RPC_E_CHANGED_MODE => Some(Self(false)),
            Err(_) => None,
        }
    }
}
impl Drop for Apartment {
    fn drop(&mut self) {
        if self.0 {
            // SAFETY: Balance only this thread's successful RoInitialize call.
            unsafe { RoUninitialize() };
        }
    }
}

struct Icon(HICON);
impl Icon {
    fn load(path: &Path, association: bool) -> Option<Self> {
        // Unlike filesystem APIs, the Shell does not accept forward slashes in executable paths.
        let mut wide: Vec<u16> = path
            .as_os_str()
            .encode_wide()
            .map(|unit| {
                if unit == u16::from(b'/') {
                    u16::from(b'\\')
                } else {
                    unit
                }
            })
            .collect();
        if (!association && !path.is_absolute()) || wide.contains(&0) {
            return None;
        }
        wide.push(0);
        let mut info = SHFILEINFOW::default();
        // SAFETY: The path is terminated and info is writable; SHGFI_ICON transfers icon ownership.
        let result = unsafe {
            SHGetFileInfoW(
                wide.as_ptr(),
                windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_NORMAL,
                &mut info,
                size_of::<SHFILEINFOW>() as u32,
                SHGFI_ICON
                    | SHGFI_LARGEICON
                    | if association {
                        SHGFI_USEFILEATTRIBUTES
                    } else {
                        0
                    },
            )
        };
        if result == 0 || info.hIcon.is_null() {
            return None;
        }
        let icon = Self(info.hIcon);
        if association && super::association::is_unassociated(info.iIcon) {
            return None;
        }
        Some(icon)
    }

    fn extract(path: &Path) -> Option<Self> {
        let wide: Vec<_> = path.as_os_str().encode_wide().chain(Some(0)).collect();
        let mut icon = ptr::null_mut();
        // SAFETY: The terminated local path and output handle live through the call.
        let count = unsafe {
            PrivateExtractIconsW(
                wide.as_ptr(),
                0,
                ICON_SIZE,
                ICON_SIZE,
                &mut icon,
                ptr::null_mut(),
                1,
                0,
            )
        };
        (count == 1 && !icon.is_null()).then(|| Self(icon))
    }
}
impl Drop for Icon {
    fn drop(&mut self) {
        // SAFETY: This icon was allocated by SHGetFileInfoW and is no longer in use.
        unsafe { DestroyIcon(self.0) };
    }
}

/// Return small, self-contained artwork; unavailable icons fall back to the menu's standard glyph.
pub(crate) fn application(path: &Path) -> Option<String> {
    let _apartment = Apartment::enter()?;
    let terminal = terminal_icon_source(path);
    png(&Icon::load(terminal.as_deref().unwrap_or(path), false)?)
}

pub(super) fn download(path: &Path) -> Option<String> {
    let extension = path.extension()?.to_str()?.to_ascii_lowercase();
    let _apartment = Apartment::enter()?;
    let local = crate::codex_gui::execution_path(path);
    let local = Path::new(&local);
    let embedded = match extension.as_str() {
        "msi" => super::msi::product_icon(local, |file| {
            Icon::extract(file).and_then(|icon| png(&icon))
        }),
        "exe" | "ico" | "dll" => Icon::extract(local).and_then(|icon| png(&icon)),
        _ => None,
    };
    // A type lookup never follows a downloaded shortcut or opens a document to obtain its icon.
    embedded.or_else(|| {
        let icon = Icon::load(Path::new(&format!("file.{extension}")), true)
            .or_else(|| Icon::extract(&super::association::executable(&extension)?))?;
        png(&icon)
    })
}

fn png(icon: &Icon) -> Option<String> {
    let rgba = Surface::new(ICON_SIZE, ICON_SIZE)?.icon_rgba(icon.0)?;
    let (pixels, _) = rgba.as_chunks::<4>();
    if pixels.iter().all(|pixel| pixel[3] == 0) {
        return None;
    }
    let mut png = Vec::new();
    image::ImageEncoder::write_image(
        image::codecs::png::PngEncoder::new(&mut png),
        &rgba,
        ICON_SIZE as u32,
        ICON_SIZE as u32,
        image::ExtendedColorType::Rgba8,
    )
    .ok()?;
    Some(format!("data:image/png;base64,{}", STANDARD.encode(png)))
}

fn terminal_icon_source(path: &Path) -> Option<PathBuf> {
    if !path.file_name()?.eq_ignore_ascii_case("wt.exe") {
        return None;
    }
    // The App Execution Alias has a generic icon; use the installed Terminal application's artwork.
    const FAMILIES: [&str; 3] = [
        "Microsoft.WindowsTerminal_8wekyb3d8bbwe",
        "Microsoft.WindowsTerminalPreview_8wekyb3d8bbwe",
        "Microsoft.WindowsTerminalCanary_8wekyb3d8bbwe",
    ];
    let manager = PackageManager::new().ok()?;
    FAMILIES.into_iter().find_map(|family| {
        let packages = manager
            .FindPackagesByUserSecurityIdPackageFamilyName(&HSTRING::new(), &HSTRING::from(family))
            .ok()?;
        packages.into_iter().find_map(|package| {
            let location = package.InstalledLocation().ok()?.Path().ok()?;
            let executable = PathBuf::from(location.to_string()).join("WindowsTerminal.exe");
            executable.is_file().then_some(executable)
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shell_icon_is_a_visible_png() {
        let path = Path::new(&std::env::var_os("SystemRoot").unwrap()).join("explorer.exe");
        assert_visible_icon(&path);
        assert_visible_icon(Path::new(&path.to_string_lossy().replace('\\', "/")));
    }

    fn assert_visible_icon(path: &Path) {
        let icon = application(path).expect("Explorer icon");
        let bytes = STANDARD
            .decode(icon.strip_prefix("data:image/png;base64,").unwrap())
            .unwrap();
        let pixels = image::load_from_memory(&bytes).unwrap().into_rgba8();
        assert_eq!(pixels.dimensions(), (ICON_SIZE as u32, ICON_SIZE as u32));
        assert!(pixels.pixels().any(|pixel| pixel.0[3] > 0));
    }
}

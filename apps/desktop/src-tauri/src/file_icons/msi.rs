//! Read the installer's advertised product artwork without starting an installation.
use std::{io::Write, os::windows::ffi::OsStrExt, path::Path};
use windows_sys::Win32::System::ApplicationInstallationAndServicing::*;

const MAX_ICON_BYTES: u32 = 2 * 1024 * 1024;
const PRODUCT_ICON: &str = "SELECT `Icon`.`Data` FROM `Icon`, `Property` WHERE \
    `Icon`.`Name` = `Property`.`Value` AND `Property`.`Property` = 'ARPPRODUCTICON'";
const OTHER_ICONS: &str = "SELECT `Data` FROM `Icon`";

#[derive(Default)]
struct Handle(MSIHANDLE);
impl Drop for Handle {
    fn drop(&mut self) {
        if self.0 != 0 {
            // SAFETY: Each successful database, view or record acquisition transfers one handle here.
            unsafe { MsiCloseHandle(self.0) };
        }
    }
}

pub(super) fn product_icon(
    path: &Path,
    render: impl Fn(&Path) -> Option<String>,
) -> Option<String> {
    let wide: Vec<_> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut db = Handle::default();
    // SAFETY: The path is terminated and the output is writable. Read-only database access runs no actions.
    if unsafe { MsiOpenDatabaseW(wide.as_ptr(), MSIDBOPEN_READONLY, &mut db.0) } != 0 {
        return None;
    }
    [PRODUCT_ICON, OTHER_ICONS].iter().find_map(|sql| {
        let query: Vec<_> = sql.encode_utf16().chain(Some(0)).collect();
        let mut view = Handle::default();
        // SAFETY: The query is constant and terminated; both handles live through iteration.
        unsafe {
            if MsiDatabaseOpenViewW(db.0, query.as_ptr(), &mut view.0) != 0
                || MsiViewExecute(view.0, 0) != 0
            {
                return None;
            }
        }
        // A package can contain unrelated shortcut icons. Bound fallback work for a single row.
        for _ in 0..4 {
            let mut row = Handle::default();
            // SAFETY: view is executed and row owns the returned record.
            if unsafe { MsiViewFetch(view.0, &mut row.0) } != 0 {
                break;
            }
            if let Some(icon) = stream_file(&row).and_then(|path| render(&path)) {
                return Some(icon);
            }
        }
        None
    })
}

fn stream_file(row: &Handle) -> Option<tempfile::TempPath> {
    // SAFETY: Column one of both queries is the binary icon stream.
    let size = unsafe { MsiRecordDataSize(row.0, 1) };
    if !(4..=MAX_ICON_BYTES).contains(&size) {
        return None;
    }
    let mut bytes = vec![0; size as usize];
    let mut count = size;
    // SAFETY: The buffer is allocated to the byte count supplied to Windows Installer.
    if unsafe { MsiRecordReadStream(row.0, 1, bytes.as_mut_ptr(), &mut count) } != 0
        || count != size
    {
        return None;
    }
    let suffix = if bytes.starts_with(b"\0\0\x01\0") {
        ".ico"
    } else if bytes.starts_with(b"MZ") {
        ".dll"
    } else {
        return None;
    };
    // Windows' resource extractor accepts file paths. Only the bounded icon stream is materialized.
    let mut file = tempfile::Builder::new().suffix(suffix).tempfile().ok()?;
    file.write_all(&bytes).ok()?;
    // PrivateExtractIconsW requires the writer to be closed before it opens the stream file.
    Some(file.into_temp_path())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use windows_sys::w;

    #[test]
    fn prefers_the_advertised_icon_to_the_first_shortcut() {
        let root = tempfile::tempdir().unwrap();
        let icons = root.path().join("Icon");
        fs::create_dir(&icons).unwrap();
        fs::write(icons.join("a.ico"), b"\0\0\x01\0a").unwrap();
        fs::write(icons.join("z.ico"), include_bytes!("../../icons/icon.ico")).unwrap();
        fs::write(
            root.path().join("Icon.idt"),
            concat!(
                "Name\tData\r\ns72\tv0\r\n",
                "Icon\tName\r\nA\ta.ico\r\nZ\tz.ico\r\n"
            ),
        )
        .unwrap();
        fs::write(
            root.path().join("Property.idt"),
            concat!(
                "Property\tValue\r\ns72\tl0\r\n",
                "Property\tProperty\r\nARPPRODUCTICON\tZ\r\n"
            ),
        )
        .unwrap();
        let path = root.path().join("sample.msi");
        let wide = |path: &Path| {
            path.as_os_str()
                .encode_wide()
                .chain(Some(0))
                .collect::<Vec<_>>()
        };
        let mut db = Handle::default();
        // SAFETY: Only the private fixture database is created; both imported table paths are terminated.
        unsafe {
            assert_eq!(
                MsiOpenDatabaseW(wide(&path).as_ptr(), MSIDBOPEN_CREATE, &mut db.0),
                0
            );
            for table in [w!("Icon.idt"), w!("Property.idt")] {
                assert_eq!(
                    MsiDatabaseImportW(db.0, wide(root.path()).as_ptr(), table),
                    0
                );
            }
            assert_eq!(MsiDatabaseCommit(db.0), 0);
        }
        drop(db);
        let selected = product_icon(&path, |file| Some(hex::encode(fs::read(file).unwrap())));
        assert_eq!(
            selected.unwrap(),
            hex::encode(include_bytes!("../../icons/icon.ico"))
        );
        let expected = crate::file_icons::download(&icons.join("z.ico")).unwrap();
        assert_eq!(
            crate::file_icons::download(&path).as_deref(),
            Some(expected.as_str())
        );
    }
}

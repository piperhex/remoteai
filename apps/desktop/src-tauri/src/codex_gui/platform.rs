use std::path::Path;
use tokio::process::Command;

/// Enumerate assigned drive letters without opening potentially unavailable volumes.
pub(super) fn directory_roots() -> Vec<std::path::PathBuf> {
    #[cfg(windows)]
    {
        // SAFETY: GetLogicalDrives takes no pointers and returns the process's drive bitmask.
        let drives = unsafe { windows_sys::Win32::Storage::FileSystem::GetLogicalDrives() };
        (b'A'..=b'Z')
            .filter(|letter| drives & (1 << (letter - b'A')) != 0)
            .map(|letter| std::path::PathBuf::from(format!("{}:\\", char::from(letter))))
            .collect()
    }
    #[cfg(not(windows))]
    vec![std::path::PathBuf::from("/")]
}

/// Resolve shortcuts without checking redirected folders over a network connection.
pub(super) fn directory_shortcuts() -> [Option<std::path::PathBuf>; 6] {
    #[cfg(windows)]
    {
        use windows::Win32::UI::Shell::{
            FOLDERID_Desktop, FOLDERID_Documents, FOLDERID_Downloads, FOLDERID_Pictures,
            FOLDERID_Profile, FOLDERID_Videos,
        };
        [
            FOLDERID_Profile,
            FOLDERID_Desktop,
            FOLDERID_Downloads,
            FOLDERID_Documents,
            FOLDERID_Pictures,
            FOLDERID_Videos,
        ]
        .map(|id| known_folder(&id))
    }
    #[cfg(not(windows))]
    [
        dirs::home_dir(),
        dirs::desktop_dir(),
        dirs::download_dir(),
        dirs::document_dir(),
        dirs::picture_dir(),
        dirs::video_dir(),
    ]
}

#[cfg(windows)]
fn known_folder(id: &windows::core::GUID) -> Option<std::path::PathBuf> {
    use std::{ffi::OsString, os::windows::ffi::OsStringExt};
    use windows::Win32::{
        System::Com::CoTaskMemFree,
        UI::Shell::{SHGetKnownFolderPath, KF_FLAG_DONT_VERIFY},
    };
    // SAFETY: the OS returns a NUL-terminated allocation; copy it before freeing with its allocator.
    unsafe {
        let value = SHGetKnownFolderPath(id, KF_FLAG_DONT_VERIFY, None).ok()?;
        let path = std::path::PathBuf::from(OsString::from_wide(value.as_wide()));
        CoTaskMemFree(Some(value.0.cast()));
        Some(path)
    }
}

pub(crate) fn execution_path(path: &Path) -> String {
    let value = path.to_string_lossy();
    #[cfg(windows)]
    {
        if let Some(unc) = value.strip_prefix(r"\\?\UNC\") {
            return format!(r"\\{unc}");
        }
        value.strip_prefix(r"\\?\").unwrap_or(&value).to_owned()
    }
    #[cfg(not(windows))]
    value.into_owned()
}

/// Only ordinary drive and network directories have an equivalent short spelling.
/// Keep volume devices and names requiring verbatim semantics intact.
pub(super) fn ordinary_project_path(cwd: &str) -> Option<String> {
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        if !cwd.starts_with(r"\\?\") || cwd.split('\\').any(|part| part.ends_with(['.', ' '])) {
            return None;
        }
        let path = Path::new(cwd);
        if matches!(path.components().next(), Some(Component::Prefix(prefix))
            if matches!(prefix.kind(), Prefix::VerbatimDisk(_) | Prefix::VerbatimUNC(_, _)))
            && path.is_absolute()
        {
            return Some(execution_path(path));
        }
    }
    #[cfg(not(windows))]
    let _ = cwd;
    None
}

/// Match project headings without using the comparison key for filesystem operations.
pub(super) fn project_key(cwd: String) -> String {
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        let path = Path::new(&cwd);
        if matches!(path.components().next(), Some(Component::Prefix(prefix))
            if matches!(prefix.kind(), Prefix::Disk(_) | Prefix::UNC(_, _)))
            && path.is_absolute()
        {
            let mut key = comparable_path(&cwd);
            if key.ends_with(':') {
                key.push('/');
            }
            return key;
        }
    }
    cwd
}

pub(super) fn comparable_path(path: &str) -> String {
    #[cfg(windows)]
    {
        let path = execution_path(Path::new(path)).replace('\\', "/");
        path.strip_prefix("//?/")
            .unwrap_or(&path)
            .trim_end_matches('/')
            .to_lowercase()
    }
    #[cfg(not(windows))]
    path.trim_end_matches('/').to_owned()
}

pub(super) fn hide_window(command: &mut Command) {
    #[cfg(windows)]
    command.creation_flags(0x08000000); // CREATE_NO_WINDOW: CLI transport must not open a console.
    #[cfg(not(windows))]
    let _ = command;
}

/// Store execution aliases cannot start under a restricted token. Ask only the GUI server
/// to use an installed shell without hiding other WindowsApps commands from any projects.
#[cfg(windows)]
pub(super) fn sandbox_shell_fallback() -> Option<std::path::PathBuf> {
    use std::{env, os::windows::fs::MetadataExt, path::PathBuf};
    use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

    if env::var_os("CODEX_POWERSHELL_PATH").is_some() {
        return None;
    }
    let aliases = PathBuf::from(env::var_os("LOCALAPPDATA")?).join(r"Microsoft\WindowsApps");
    let mut saw_alias = false;
    for dir in env::split_paths(&env::var_os("PATH")?) {
        if !dir.is_absolute() || dir.as_os_str().to_string_lossy().starts_with(r"\\") {
            continue;
        }
        let candidate = dir.join("pwsh.exe");
        let Ok(file) = candidate.symlink_metadata() else {
            continue;
        };
        if (dir == aliases || dir.parent() == Some(&aliases))
            && file.len() == 0
            && file.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
        {
            saw_alias = true;
        } else if candidate.is_file() {
            return saw_alias.then_some(candidate);
        }
    }
    if !saw_alias {
        return None;
    }
    let system = PathBuf::from(env::var_os("SystemRoot")?)
        .join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
    system.is_file().then_some(system)
}

pub(super) fn hide_git_window(command: &mut std::process::Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW for background Git operations.
    }
    #[cfg(not(windows))]
    let _ = command;
}

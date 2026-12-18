use std::path::Path;
use webkit2gtk::{
    gio::{prelude::AppInfoExt, AppInfo, DesktopAppInfo},
    glib::{self, KeyFile, KeyFileFlags},
};

const INSTALLED: &str = "Remote AI.desktop";
const PORTABLE: &str = "dev.codex.switch.AppImage.desktop";

pub(super) fn is_default() -> bool {
    let id = if tauri::Env::default().appimage.is_some() {
        PORTABLE
    } else {
        INSTALLED
    };
    ["http", "https"].iter().all(|scheme| {
        AppInfo::default_for_uri_scheme(scheme)
            .and_then(|app| app.id())
            .as_deref()
            == Some(id)
    })
}

// Desktop Entry Exec values use double quotes, with a separate escaping layer for field codes.
// KeyFile handles the on-disk escaping of backslashes when saving the entry.
fn desktop_command(image: &str) -> Option<String> {
    // GIO checks the first executable before expanding %% to %. In that case pass the absolute
    // path as an argument to env, never as a shell expression or an environment assignment.
    let mut command = if image.contains('%') {
        if image.contains('=') {
            return None;
        }
        String::from("/usr/bin/env -- \"")
    } else {
        String::from("\"")
    };
    for c in image.chars() {
        match c {
            '"' | '\\' | '$' | '`' => command.push('\\'),
            '%' => command.push('%'),
            c if c.is_control() => return None,
            _ => {}
        }
        command.push(c);
    }
    command.push_str("\" %U");
    Some(command)
}

// An unpackaged AppImage has no installed desktop entry. Only create one on explicit request,
// pointing at the persistent AppImage file rather than its temporary mount.
fn portable(image: &Path) -> Option<DesktopAppInfo> {
    if !image.is_absolute() || !image.is_file() {
        return None;
    }
    let entry = KeyFile::new();
    let source = include_str!("../../linux/remoteai.desktop")
        .replace("{{name}}", "Remote AI")
        .replace("{{icon}}", "csw")
        .replace("{{exec}}", "csw");
    entry.load_from_data(&source, KeyFileFlags::NONE).ok()?;
    entry.set_string("Desktop Entry", "Exec", &desktop_command(image.to_str()?)?);
    entry.set_boolean("Desktop Entry", "NoDisplay", true);
    let applications = glib::user_data_dir().join("applications");
    std::fs::create_dir_all(&applications).ok()?;
    let path = applications.join(PORTABLE);
    entry.save_to_file(&path).ok()?;
    DesktopAppInfo::from_filename(path)
}

pub(super) fn request() -> bool {
    let app = match tauri::Env::default().appimage {
        Some(path) => portable(Path::new(&path)),
        None => DesktopAppInfo::new(INSTALLED),
    };
    let Some(app) = app else { return false };
    [
        "x-scheme-handler/http",
        "x-scheme-handler/https",
        "text/html",
    ]
    .iter()
    .all(|mime| app.set_as_default_for_type(mime).is_ok())
        && is_default()
}

#[cfg(test)]
mod tests {
    use super::desktop_command;

    #[test]
    fn appimage_path_is_a_single_literal_argument() {
        assert_eq!(
            desktop_command(r#"/tmp/Remote AI "$HOME" %U \ `.AppImage"#).as_deref(),
            Some(r#"/usr/bin/env -- "/tmp/Remote AI \"\$HOME\" %%U \\ \`.AppImage" %U"#)
        );
        assert_eq!(
            desktop_command("/tmp/Remote AI.AppImage").as_deref(),
            Some(r#""/tmp/Remote AI.AppImage" %U"#)
        );
        assert!(desktop_command("/tmp/100%=ok.AppImage").is_none());
        assert!(desktop_command("/tmp/Remote\nAI.AppImage").is_none());
    }
}

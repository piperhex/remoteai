//! WebView2 restores F7 across restarts, overriding Blink's initial caret browsing setting.
//! Reset just the app's saved switch on cold start. F7 remains available during the session.

use serde_json::value::RawValue;
use std::{
    collections::HashMap,
    fs,
    io::{self, Write},
    path::Path,
};
use tauri::{utils::config::WindowConfig, AppHandle, Manager};

pub(super) fn prepare(app: &AppHandle, config: &WindowConfig) -> tauri::Result<()> {
    // Custom data directories and the embedded site's browser profiles have their own preferences.
    if config.data_directory.is_some() || std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").is_some() {
        return Ok(());
    }
    reset(&app.path().app_local_data_dir()?.join("EBWebView"))?;
    Ok(())
}

fn reset(profile: &Path) -> io::Result<()> {
    let lock = profile.join("lockfile");
    if lock.try_exists()? {
        return Ok(());
    }
    let directory = profile.join("Default");
    let path = directory.join("Preferences");
    let original = match fs::read_to_string(&path) {
        Ok(text) => text,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    let Some(flag) = enabled_flag(&original)? else {
        return Ok(());
    };
    // Keep all other bytes intact, including unknown fields and numeric values.
    let offset = flag.as_ptr().addr() - original.as_ptr().addr();
    let mut file = tempfile::NamedTempFile::new_in(directory)?;
    file.write_all(&original.as_bytes()[..offset])?;
    file.write_all(b"false")?;
    file.write_all(&original.as_bytes()[offset + flag.len()..])?;
    file.as_file().sync_all()?;
    if !lock.try_exists()? && fs::read_to_string(&path)? == original {
        file.persist(path).map_err(|error| error.error)?;
    }
    Ok(())
}

/// The returned token borrows from the original JSON, so unrelated "enabled" keys cannot match.
fn enabled_flag(mut json: &str) -> serde_json::Result<Option<&str>> {
    for key in ["settings", "a11y", "caretbrowsing", "enabled"] {
        let fields: HashMap<String, &RawValue> = serde_json::from_str(json)?;
        let Some(value) = fields.get(key) else {
            return Ok(None);
        };
        json = value.get();
    }
    Ok((json == "true").then_some(json))
}

#[cfg(test)]
mod tests {
    use super::*;

    const ON: &str = r#"{"settings":{"a11y":{"caretbrowsing":{"enabled":true}}}}"#;

    #[test]
    fn resets_only_the_caret_preference_and_allows_another_start() {
        let profile = tempfile::tempdir().unwrap();
        let directory = profile.path().join("Default");
        fs::create_dir(&directory).unwrap();
        let path = directory.join("Preferences");
        let original = r#"{
            "enabled":true, "name":"中文", "id":123456789123456789123456789,
            "settings":{"a11y":{"caretbrowsing":{"show_dialog":true,"enabled" : true}}},
            "other":{"caretbrowsing":{"enabled":true}}
        }"#;
        fs::write(&path, original).unwrap();
        reset(profile.path()).unwrap();
        reset(profile.path()).unwrap();
        assert_eq!(
            fs::read_to_string(path).unwrap(),
            original.replace(" : true", " : false")
        );
    }

    #[test]
    fn leaves_missing_disabled_and_unrecognized_preferences_alone() {
        let profile = tempfile::tempdir().unwrap();
        reset(profile.path()).unwrap();
        assert!(!profile.path().join("Default").exists());
        for value in [
            "{}",
            &ON.replace("true", "false"),
            &ON.replace("true", r#""true""#),
        ] {
            assert_eq!(enabled_flag(value).unwrap(), None);
        }
    }

    #[test]
    fn never_replaces_active_or_invalid_preferences() {
        let profile = tempfile::tempdir().unwrap();
        let directory = profile.path().join("Default");
        fs::create_dir(&directory).unwrap();
        let path = directory.join("Preferences");
        fs::write(&path, "{").unwrap();
        assert!(reset(profile.path()).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "{");
        fs::write(&path, ON).unwrap();
        fs::write(profile.path().join("lockfile"), "").unwrap();
        reset(profile.path()).unwrap();
        assert_eq!(fs::read_to_string(path).unwrap(), ON);
    }
}

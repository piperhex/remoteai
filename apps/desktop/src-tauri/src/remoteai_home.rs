use remoteai_home::{Location, Programs, Registry};
use std::{
    io,
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager, Runtime};

const FAILED: &str = "HOME_FAILED";
const INVALID: &str = "HOME_INVALID";
const BUSY: &str = "HOME_BUSY";

fn error(e: io::Error) -> String {
    eprintln!("RemoteAI Home: {e}");
    match e.kind() {
        io::ErrorKind::InvalidInput => INVALID,
        io::ErrorKind::WouldBlock => BUSY,
        _ => FAILED,
    }
    .into()
}

fn programs() -> io::Result<Programs> {
    Ok(Programs {
        migrator: std::env::current_exe()?.with_file_name(format!(
            "{}{}",
            remoteai_home::HELPER,
            std::env::consts::EXE_SUFFIX
        )),
        desktop: tauri::process::current_binary(&tauri::Env::default())?,
    })
}

pub(crate) fn start() -> io::Result<Option<remoteai_home::Session>> {
    Registry::system()?.start(&programs()?)
}

/// Standalone browser and MCP helpers run before a Tauri AppHandle exists.
pub(crate) fn helper_root(base: Option<PathBuf>) -> Option<PathBuf> {
    let base = base?;
    if Some(&base) != dirs::data_dir().as_ref() {
        return Some(base.join(remoteai_home::IDENTIFIER));
    }
    Registry::system().ok()?.helper_home().ok()
}

fn check_desktop<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    if app.try_state::<remoteai_home::Session>().is_none() {
        return Err(FAILED.into());
    }
    Ok(())
}

fn check_codex_homes<R: Runtime>(app: &AppHandle<R>, directory: &Path) -> Result<(), String> {
    let directory = directory.canonicalize().map_err(|_| INVALID.to_owned())?;
    let saved = crate::storage::read_app_settings(app)?.codex_homes;
    let homes = saved
        .into_iter()
        .map(|h| PathBuf::from(h.path))
        .chain(
            crate::codex_home::resolve_all()?
                .into_iter()
                .map(|h| h.path),
        )
        .chain([crate::codex_home::gui_home(app)?]);
    for home in homes {
        if home
            .canonicalize()
            .is_ok_and(|home| directory.starts_with(&home) || home.starts_with(&directory))
        {
            return Err(INVALID.into());
        }
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn remoteai_home_location<R: Runtime>(
    app: AppHandle<R>,
) -> Result<Location, String> {
    check_desktop(&app)?;
    tauri::async_runtime::spawn_blocking(|| Registry::system()?.location())
        .await
        .map_err(|_| FAILED.to_owned())?
        .map_err(error)
}

#[tauri::command]
pub(crate) async fn migrate_remoteai_home<R: Runtime>(
    app: AppHandle<R>,
    target: PathBuf,
    copy: bool,
) -> Result<(), String> {
    check_desktop(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        check_codex_homes(&app, &target)?;
        Registry::system()
            .and_then(|r| r.request(&target, copy, &programs()?))
            .map_err(error)?;
        app.exit(0);
        Ok(())
    })
    .await
    .map_err(|_| FAILED.to_owned())?
}

#[tauri::command]
pub(crate) async fn clean_previous_remoteai_home<R: Runtime>(
    app: AppHandle<R>,
    id: uuid::Uuid,
) -> Result<(), String> {
    check_desktop(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let registry = Registry::system().map_err(error)?;
        let state = registry.location().map_err(error)?;
        let old = state
            .history
            .iter()
            .find(|home| home.id == id)
            .ok_or(FAILED)?;
        check_codex_homes(&app, &old.path).map_err(|_| FAILED.to_owned())?;
        registry.clean(id).map_err(error)
    })
    .await
    .map_err(|_| FAILED.to_owned())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn configured_home_is_used_by_accounts_settings_and_the_builtin_agent() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let app = tauri::test::mock_builder()
            .manage(tauri::path::AppDataDirectory(root.to_path_buf()))
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        assert_eq!(app.path().app_data_dir().unwrap(), root);
        assert_eq!(
            crate::storage::app_settings_path(app.handle()).unwrap(),
            root.join("settings.json")
        );
        assert_eq!(
            crate::storage::resolve_paths(app.handle())
                .unwrap()
                .accounts,
            root.join("accounts")
        );
        assert_eq!(
            crate::codex_home::default_gui_home(app.handle()).unwrap(),
            root.join(".codex")
        );
        #[cfg(windows)]
        assert_ne!(app.path().app_local_data_dir().unwrap(), root);
    }
}

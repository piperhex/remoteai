use super::{page::Page, Error, Result};
use std::{collections::HashMap, sync::Mutex};
use tauri::{AppHandle, Manager};

#[derive(Default)]
struct Surfaces(Mutex<HashMap<String, Owner>>);

struct Owner {
    #[cfg(windows)]
    extension: String,
    popup: bool,
    focus_on_show: bool,
}

pub(super) fn remember(app: &AppHandle, label: String, page: &Page) -> Result<()> {
    if page.address.scheme() != "chrome-extension" {
        return Ok(());
    }
    #[cfg(windows)]
    let extension = page.address.host_str().ok_or(Error::Invalid)?.to_owned();
    if app.try_state::<Surfaces>().is_none() {
        app.manage(Surfaces::default());
    }
    let state = app.state::<Surfaces>();
    state.0.lock().map_err(|_| Error::Engine)?.insert(
        label,
        Owner {
            #[cfg(windows)]
            extension,
            popup: page.is_popup(),
            focus_on_show: page.is_popup(),
        },
    );
    Ok(())
}

pub(super) fn forget(app: &AppHandle, label: &str) -> Result<()> {
    if let Some(state) = app.try_state::<Surfaces>() {
        state.0.lock().map_err(|_| Error::Engine)?.remove(label);
    }
    Ok(())
}

pub(super) fn is_popup(app: &AppHandle, label: &str) -> Result<bool> {
    let Some(state) = app.try_state::<Surfaces>() else {
        return Ok(false);
    };
    let guard = state.0.lock().map_err(|_| Error::Engine)?;
    Ok(guard.get(label).is_some_and(|owner| owner.popup))
}

pub(super) fn focus_on_show(app: &AppHandle, label: &str) -> Result<bool> {
    let Some(state) = app.try_state::<Surfaces>() else {
        return Ok(false);
    };
    let mut guard = state.0.lock().map_err(|_| Error::Engine)?;
    Ok(guard
        .get_mut(label)
        .is_some_and(|owner| std::mem::take(&mut owner.focus_on_show)))
}

#[cfg(windows)]
pub(super) fn for_extension(app: &AppHandle, id: &str) -> Result<Vec<String>> {
    let Some(state) = app.try_state::<Surfaces>() else {
        return Ok(Vec::new());
    };
    let guard = state.0.lock().map_err(|_| Error::Engine)?;
    Ok(guard
        .iter()
        .filter(|(_, owner)| owner.extension == id)
        .map(|(label, _)| label.clone())
        .collect())
}

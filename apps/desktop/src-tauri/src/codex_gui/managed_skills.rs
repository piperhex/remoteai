use std::path::PathBuf;

/// All clients load skills from the host, including LAN browsers that skip desktop plugin setup.
pub(super) async fn refresh(home: PathBuf) {
    let result = tauri::async_runtime::spawn_blocking(move || {
        for result in [
            crate::chrome_plugin::refresh_skill(&home),
            crate::computer_use::refresh_skill(&home),
            crate::remote_command::refresh_skill(&home),
        ] {
            if let Err(error) = result {
                // A foreign skill or unavailable installation must not hide the rest of the catalog.
                eprintln!("Managed skill refresh failed: {error}");
            }
        }
    })
    .await;
    if let Err(error) = result {
        eprintln!("Managed skill refresh worker failed: {error}");
    }
}

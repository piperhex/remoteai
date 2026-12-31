//! The display lease outlives each encoder, USB mapping and Wi-Fi connection.
use super::{Failure, Mode};
use crate::remote_desktop::{self as desktop, displays::Opened, extension, monitors::Monitor};
use std::path::PathBuf;

pub(super) struct Host {
    pub runtime: PathBuf,
    #[cfg(all(test, windows))]
    pub fixture: Option<PathBuf>,
    #[cfg(target_os = "macos")]
    pub settings_root: PathBuf,
}

impl Host {
    #[cfg(target_os = "macos")]
    pub async fn open(&self, mode: Mode, expires_at: u64) -> Result<Display, Failure> {
        let runtime = self.runtime.clone();
        let options = desktop::sessions::Options {
            expires_at: Some(expires_at),
            capture_group: None,
            settings_root: self.settings_root.clone(),
        };
        tokio::task::spawn_blocking(move || {
            let opened = desktop::permissions::open_extension(&runtime, mode, options)
                .map_err(extension::error_key)
                .map_err(Failure::from_key)?;
            // Build the RAII lease inside the task so cancellation during display arrival
            // also closes the session and releases the virtual screen.
            Display::new(opened, mode)
        })
        .await
        .map_err(|_| Failure::Lost)?
    }

    #[cfg(windows)]
    pub async fn open(&self, mode: Mode, expires_at: u64) -> Result<Display, Failure> {
        #[cfg(test)]
        if let Some(settings_root) = self.fixture.clone() {
            let runtime = self.runtime.clone();
            let opened = tokio::task::spawn_blocking(move || {
                extension::create(
                    &runtime,
                    mode,
                    Default::default(),
                    desktop::sessions::Options {
                        expires_at: Some(expires_at),
                        capture_group: None,
                        settings_root,
                    },
                )
            })
            .await
            .map_err(|_| Failure::Lost)?
            .map_err(extension::error_key)
            .map_err(Failure::from_key)?;
            return Display::new(opened, mode);
        }
        let opened = extension::remote_desktop_extend(mode, expires_at)
            .await
            .map_err(Failure::from_key)?;
        Display::new(opened, mode)
    }
}

pub(super) struct Display {
    pub id: String,
    display_id: String,
    pub mode: Mode,
}

impl Display {
    fn new(opened: Opened, mode: Mode) -> Result<Self, Failure> {
        let display = Self {
            id: opened.id,
            display_id: opened.display_id,
            mode,
        };
        if !matches!(opened.displays.as_slice(), [info] if info.id == display.display_id
            && mode.check_display(info).is_ok())
        {
            return Err(Failure::Mode);
        }
        Ok(display)
    }

    pub async fn target(&mut self, wanted: Mode) -> Result<Monitor, Failure> {
        if self.mode != wanted {
            if !rotated(self.mode, wanted) {
                return Err(Failure::Mode);
            }
            self.rotate().await?;
            self.mode = wanted;
        }
        let name = self.display_id.clone();
        tokio::task::spawn_blocking(move || {
            desktop::session_access::check().map_err(|_| Failure::Denied)?;
            let monitor = desktop::monitors::list()
                .map_err(|_| Failure::Lost)?
                .into_iter()
                .find(|m| m.info.id == name)
                .ok_or(Failure::Lost)?;
            #[cfg(target_os = "macos")]
            desktop::session_access::check_extension(monitor.handle)
                .map_err(extension::error_key)
                .map_err(Failure::from_key)?;
            wanted
                .check_display(&monitor.info)
                .map_err(|_| Failure::Mode)?;
            Ok(monitor)
        })
        .await
        .map_err(|_| Failure::Lost)?
    }

    async fn rotate(&self) -> Result<(), Failure> {
        #[cfg(windows)]
        let info: desktop::displays::DisplayInfo =
            if crate::desktop_service::delegation::delegated(&self.id) {
                crate::desktop_service::delegation::call(
                    "remote_desktop_extension_rotate",
                    &self.id,
                    serde_json::json!({}),
                )
                .await
                .map_err(|_| Failure::Mode)?
            } else {
                #[cfg(not(test))]
                return Err(Failure::Lost);
                #[cfg(test)]
                self.rotate_local().await?
            };
        #[cfg(target_os = "macos")]
        let info = self.rotate_local().await?;
        if info.id != self.display_id {
            return Err(Failure::Lost);
        }
        Ok(())
    }

    #[cfg(any(target_os = "macos", test))]
    async fn rotate_local(&self) -> Result<desktop::displays::DisplayInfo, Failure> {
        let id = self.id.clone();
        tokio::task::spawn_blocking(move || desktop::privacy::extension_command(&id, true))
            .await
            .map_err(|_| Failure::Lost)?
            .map_err(extension::error_key)
            .map_err(Failure::from_key)
    }

    pub async fn close(mut self) {
        let id = std::mem::take(&mut self.id);
        if desktop::remote_desktop_close(id).await.is_err() {
            eprintln!("tablet display lease will expire");
        }
    }
}

impl Drop for Display {
    fn drop(&mut self) {
        if !self.id.is_empty() {
            let id = std::mem::take(&mut self.id);
            tokio::spawn(async move {
                let _ = desktop::remote_desktop_close(id).await;
            });
        }
    }
}

fn rotated(previous: Mode, wanted: Mode) -> bool {
    previous.width == wanted.height && previous.height == wanted.width && previous.fps == wanted.fps
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reconnect_can_only_swap_prepared_orientations() {
        let a = Mode {
            width: 3200,
            height: 2136,
            fps: 144,
        };
        let b = Mode {
            width: 2136,
            height: 3200,
            ..a
        };
        assert!(rotated(a, b));
        assert!(!rotated(a, Mode { fps: 60, ..b }));
        assert!(!rotated(a, Mode { height: 1080, ..b }));
    }
}

//! A tablet owns only its new output. It cannot select or reconfigure a physical display.
use super::{
    displays::{DisplayInfo, HostPlatform, Opened},
    permissions::Permissions,
    privacy::Guardian,
    sessions, DesktopError, Result, Session,
};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, Eq, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Mode {
    pub width: u32,
    pub height: u32,
    pub fps: u32,
}

impl Mode {
    pub(super) fn validate(self) -> Result<()> {
        let valid = |n| (320..=4096).contains(&n) && n % 2 == 0;
        if !valid(self.width)
            || !valid(self.height)
            || self.width * self.height > 4096 * 2304
            || !(24..=144).contains(&self.fps)
        {
            return Err(DesktopError::Resolution);
        }
        Ok(())
    }

    pub(super) fn check_display(self, display: &DisplayInfo) -> Result<()> {
        if display.primary || (display.width, display.height) != (self.width, self.height) {
            return Err(DesktopError::Resolution);
        }
        Ok(())
    }
}

impl Session {
    pub(super) fn extension(&self) -> Option<Mode> {
        self.privacy.as_ref()?.extension()
    }
}

#[cfg(windows)]
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Request {
    mode: Mode,
    expires_at: u64,
}

fn restrict(permissions: Permissions) -> Result<Permissions> {
    if !permissions.enabled || !permissions.control {
        return Err(DesktopError::Denied);
    }
    Ok(Permissions {
        clipboard_read: false,
        clipboard_write: false,
        audio: false,
        files: false,
        ..permissions
    })
}

#[cfg(windows)]
pub(super) fn open_at(root: &Path, request: Request) -> Result<Opened> {
    use crate::desktop_service::configuration;
    let config = configuration::read().map_err(|_| DesktopError::Settings)?;
    let settings_root = configuration::data_root().map_err(|_| DesktopError::Settings)?;
    let options = sessions::Options {
        expires_at: Some(request.expires_at),
        capture_group: None,
        settings_root,
    };
    let runtime = super::stream::encoder::runtime_path(root.to_owned())?;
    create(&runtime, request.mode, config.permissions, options)
}

pub(super) fn create(
    runtime: &Path,
    mode: Mode,
    permissions: Permissions,
    options: sessions::Options,
) -> Result<Opened> {
    mode.validate()?;
    let permissions = restrict(permissions)?;
    super::lease::deadline(options.expires_at)?;
    #[cfg(target_os = "macos")]
    super::macos::authorize_open(true)?;
    sessions::require_idle()?;
    let (guardian, display) = Guardian::extend(runtime, mode)?;
    let info = display.info.clone();
    let id = sessions::begin_session(display, permissions, options)?;
    if let Err(error) = super::with_lease(&id, |session| {
        session.privacy = Some(guardian);
        Ok(())
    }) {
        super::close(&id)?;
        return Err(error);
    }
    Ok(Opened {
        security: None,
        display_sessions: false,
        resolutions: vec![],
        #[cfg(windows)]
        platform: Some(HostPlatform::Windows),
        #[cfg(target_os = "macos")]
        platform: Some(HostPlatform::Macos),
        native_only: true,
        permissions,
        id,
        display_id: info.id.clone(),
        displays: vec![info],
    })
}

pub(super) fn error_key(error: DesktopError) -> String {
    match error {
        DesktopError::Denied => "client.tabletDisplay.denied",
        #[cfg(windows)]
        DesktopError::LockedWithoutUnattended => "client.tabletDisplay.denied",
        #[cfg(target_os = "macos")]
        DesktopError::ScreenPermission | DesktopError::InputPermission => {
            "client.tabletDisplay.macPermissions"
        }
        #[cfg(target_os = "macos")]
        DesktopError::MacVersion => "client.tabletDisplay.macVersion",
        DesktopError::Expired => "client.tabletDisplay.ended",
        DesktopError::Busy => "client.tabletDisplay.busy",
        DesktopError::Resolution => "client.tabletDisplay.modeError",
        #[cfg(windows)]
        DesktopError::Privacy => "client.tabletDisplay.driver",
        #[cfg(target_os = "macos")]
        DesktopError::Privacy => "client.tabletDisplay.macDisplay",
        _ => "client.tabletDisplay.lost",
    }
    .into()
}

#[cfg(windows)]
pub(super) async fn remote_desktop_extend(
    mode: Mode,
    expires_at: u64,
) -> std::result::Result<Opened, String> {
    mode.validate().map_err(error_key)?;
    super::lease::deadline(Some(expires_at)).map_err(error_key)?;
    crate::desktop_service::delegation::extend(mode, expires_at).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_both_native_orientations_and_rejects_unsafe_dimensions() {
        for (width, height) in [(3200, 2136), (2136, 3200), (1920, 1080)] {
            let mode = Mode {
                width,
                height,
                fps: 144,
            };
            assert!(mode.validate().is_ok());
            for invalid in [
                Mode { width: 321, ..mode },
                Mode {
                    height: u32::MAX,
                    ..mode
                },
                Mode { fps: 145, ..mode },
                Mode {
                    width: 4096,
                    height: 4096,
                    ..mode
                },
            ] {
                assert!(invalid.validate().is_err());
            }
            let mut info = DisplayInfo {
                width,
                height,
                name: String::new(),
                id: String::new(),
                primary: true,
            };
            assert!(mode.check_display(&info).is_err());
            info.primary = false;
            assert!(mode.check_display(&info).is_ok());
        }
    }

    #[test]
    fn extension_requires_both_grants_and_cannot_use_clipboard_or_files() {
        let mut permissions = Permissions::default();
        let granted = restrict(permissions).unwrap();
        assert!(
            !granted.audio && !granted.files && !granted.clipboard_read && !granted.clipboard_write
        );
        permissions.control = false;
        assert!(restrict(permissions).is_err());
        permissions.control = true;
        permissions.enabled = false;
        assert!(restrict(permissions).is_err());
    }
}

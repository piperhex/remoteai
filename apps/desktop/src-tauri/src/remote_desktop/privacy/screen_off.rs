use super::{prepare_mode, restore_display, GuardianProcess, Mode};
use crate::remote_desktop::{with_session, DesktopError, Result};
use std::{
    path::Path,
    sync::{Arc, Mutex, Weak},
};

/// Already-open displays in the same viewer group move to the same output on power-off.
/// The last lease closes the guardian pipe, even when the viewer closes the displays out of order.
pub(super) fn shared_process(runtime: &Path) -> Result<Arc<Mutex<GuardianProcess>>> {
    static ACTIVE: Mutex<Weak<Mutex<GuardianProcess>>> = Mutex::new(Weak::new());
    let mut active = ACTIVE.lock().map_err(|_| DesktopError::Privacy)?;
    if let Some(existing) = active.upgrade() {
        if !existing.lock().map_err(|_| DesktopError::Privacy)?.restored {
            return Ok(existing);
        }
    }
    let process = GuardianProcess::open(runtime, Mode::ScreenOff)?;
    *active = Arc::downgrade(&process);
    Ok(process)
}

#[derive(Debug, PartialEq, Eq)]
enum Transition {
    Keep,
    Create,
    Restore,
    VerifyPrivacy,
}

fn transition(off: bool, current: Option<Mode>) -> Transition {
    match (off, current) {
        (true, None) => Transition::Create,
        (false, Some(Mode::ScreenOff)) => Transition::Restore,
        (true, Some(Mode::Privacy | Mode::Hidden)) => Transition::VerifyPrivacy,
        _ => Transition::Keep,
    }
}

/// An explicit privacy session already owns an isolated output and retains its own lock policy.
/// A temporary screen-off display follows the host's power choice even for a view-only lease.
pub(in crate::remote_desktop) fn sync(id: &str, runtime: &Path) -> Result<bool> {
    if super::super::with_lease(id, |session| Ok(session.extension().is_some()))? {
        return Ok(false);
    }
    let off = crate::platform::screen_power::is_off();
    let action = with_session(id, |session| {
        Ok(transition(
            off,
            session.privacy.as_ref().map(|guard| guard.mode),
        ))
    })?;
    // A quick on/off can restore the layout between two media ticks. Reacquire the virtual output.
    if off && action == Transition::Keep && !crate::platform::screen_power::virtual_output_awake() {
        release_screen_off(id)?;
        prepare_mode(id, runtime, Mode::ScreenOff)?;
        return Ok(true);
    }
    match action {
        Transition::Create => prepare_mode(id, runtime, Mode::ScreenOff)?,
        Transition::Restore => release_screen_off(id)?,
        Transition::VerifyPrivacy => {
            let process = with_session(id, |session| {
                let guard = session.privacy.as_ref().ok_or(DesktopError::Privacy)?;
                Ok(Arc::clone(&guard.process))
            })?;
            process
                .lock()
                .map_err(|_| DesktopError::Privacy)?
                .acknowledged("verify")?;
        }
        Transition::Keep => {}
    }
    Ok(matches!(action, Transition::Create | Transition::Restore))
}

pub(in crate::remote_desktop) fn release_screen_off(id: &str) -> Result<()> {
    restore_display(id, |guard| guard.mode == Mode::ScreenOff)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ordinary_lit_sessions_preserve_the_layout_and_only_transient_displays_are_released() {
        assert_eq!(transition(false, None), Transition::Keep);
        assert_eq!(transition(true, None), Transition::Create);
        assert_eq!(transition(true, Some(Mode::ScreenOff)), Transition::Keep);
        assert_eq!(
            transition(false, Some(Mode::ScreenOff)),
            Transition::Restore
        );
        for privacy in [Mode::Privacy, Mode::Hidden] {
            assert_eq!(transition(false, Some(privacy)), Transition::Keep);
            assert_eq!(transition(true, Some(privacy)), Transition::VerifyPrivacy);
        }
    }
}

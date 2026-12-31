//! Prevent tablet input and capture in a locked or switched-out login session.
use super::{DesktopError, Result};
use core_foundation::{
    base::{CFType, TCFType},
    boolean::CFBoolean,
    dictionary::{CFDictionary, CFDictionaryRef},
    string::CFString,
};

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGSessionCopyCurrentDictionary() -> CFDictionaryRef;
    fn CGDisplayIsInMirrorSet(display: u32) -> u32;
    fn CGDisplayVendorNumber(display: u32) -> u32;
    fn CGDisplayModelNumber(display: u32) -> u32;
}

pub(in crate::remote_desktop) fn check_extension(display: u32) -> Result<()> {
    // A reconfiguration can reuse the same display ID or turn it into a mirror.
    // SAFETY: These are read-only queries on the active display enumerated by Quartz.
    let tablet = unsafe {
        CGDisplayVendorNumber(display) == 0x4353
            && CGDisplayModelNumber(display) == 0x5754
            && CGDisplayIsInMirrorSet(display) == 0
    };
    if !tablet {
        return Err(DesktopError::Privacy);
    }
    super::authorize(true)
}

pub(in crate::remote_desktop) fn check() -> Result<()> {
    // SAFETY: CoreGraphics returns a nullable, owned session dictionary under the Copy rule.
    let raw = unsafe { CGSessionCopyCurrentDictionary() };
    if raw.is_null() {
        return Err(DesktopError::Denied);
    }
    // SAFETY: The non-null dictionary contains Core Foundation keys and values. Transfer it once.
    let session = unsafe { CFDictionary::<CFString, CFType>::wrap_under_create_rule(raw) };
    let flag = |name| {
        session
            .find(CFString::new(name))
            .and_then(|value| value.downcast::<CFBoolean>())
            .map(bool::from)
    };
    if flag("kCGSSessionOnConsoleKey") != Some(true)
        || flag("CGSSessionScreenIsLocked") == Some(true)
    {
        return Err(DesktopError::Denied);
    }
    Ok(())
}

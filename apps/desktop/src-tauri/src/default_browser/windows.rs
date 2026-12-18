use windows_sys::Win32::UI::Shell::{AssocQueryStringW, ASSOCF_IS_PROTOCOL, ASSOCSTR_PROGID};
use winreg::{
    enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE},
    RegKey,
};

const CAPABILITIES: &str = r"Software\Clients\StartMenuInternet\RemoteAI\Capabilities";
const SETTINGS: &str = "ms-settings:defaultapps";

fn handles(scheme: &str) -> bool {
    let scheme: Vec<_> = scheme.encode_utf16().chain(Some(0)).collect();
    let mut buffer = [0u16; 256];
    let mut length = buffer.len() as u32;
    // SAFETY: the protocol is NUL-terminated, and length is the output capacity in UTF-16 units.
    let result = unsafe {
        AssocQueryStringW(
            ASSOCF_IS_PROTOCOL,
            ASSOCSTR_PROGID,
            scheme.as_ptr(),
            std::ptr::null(),
            buffer.as_mut_ptr(),
            &mut length,
        )
    };
    result == 0
        && String::from_utf16_lossy(&buffer)
            .trim_end_matches('\0')
            .eq_ignore_ascii_case("RemoteAI.URL")
}

pub(super) fn is_default() -> bool {
    handles("https") && handles("http")
}

fn registered(root: RegKey) -> bool {
    root.open_subkey(r"Software\RegisteredApplications")
        .and_then(|key| key.get_value::<String, _>("Remote AI"))
        .is_ok_and(|path| path.eq_ignore_ascii_case(CAPABILITIES))
}

fn settings_uri(user: bool, machine: bool) -> &'static str {
    match (user, machine) {
        (true, _) => "ms-settings:defaultapps?registeredAppUser=Remote%20AI",
        (_, true) => "ms-settings:defaultapps?registeredAppMachine=Remote%20AI",
        _ => SETTINGS,
    }
}

pub(super) fn request() -> bool {
    let uri = settings_uri(
        registered(RegKey::predef(HKEY_CURRENT_USER)),
        registered(RegKey::predef(HKEY_LOCAL_MACHINE)),
    );
    let launch = |url| tauri_plugin_opener::open_url(url, None::<&str>).is_ok();
    launch(uri) || (uri != SETTINGS && launch(SETTINGS))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_link_matches_install_scope_and_falls_back_for_portable_builds() {
        assert_eq!(settings_uri(false, false), SETTINGS);
        assert_eq!(
            settings_uri(false, true),
            "ms-settings:defaultapps?registeredAppMachine=Remote%20AI"
        );
        for machine in [true, false] {
            assert_eq!(
                settings_uri(true, machine),
                "ms-settings:defaultapps?registeredAppUser=Remote%20AI"
            );
        }
    }
}

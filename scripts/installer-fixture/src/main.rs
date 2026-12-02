#![cfg_attr(windows, windows_subsystem = "windows")]

#[cfg(all(target_env = "msvc", not(target_feature = "crt-static")))]
compile_error!("Installer fixture requires static CRT; use scripts/check-installer-fixture.mjs.");

use std::{env, process::ExitCode, thread};

fn main() -> ExitCode {
    let mut arguments = env::args().skip(1);
    let mode = arguments.next();
    match mode.as_deref() {
        // Exercise optional setup without registering a device or requesting elevation.
        Some("--driver-status" | "--provision-driver-interactive") => return ExitCode::SUCCESS,
        Some("--provision-driver") => return ExitCode::from(73),
        _ => {}
    }
    let valid_mode = matches!(mode.as_deref(), None | Some("--chrome-plugin-native-host"));
    if !valid_mode || arguments.next().is_some() {
        eprintln!("Usage: csw-installer-fixture [--chrome-plugin-native-host]");
        return ExitCode::FAILURE;
    }

    // No window or shutdown handler: the installer must close a legacy background process itself.
    loop {
        thread::park();
    }
}

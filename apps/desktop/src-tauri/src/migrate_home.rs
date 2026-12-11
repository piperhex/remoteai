#![cfg_attr(windows, windows_subsystem = "windows")]

use remoteai_home::Registry;
use std::{env, io, path::PathBuf, process::Command};
use uuid::Uuid;

fn main() -> io::Result<()> {
    let mut args = env::args_os().skip(1);
    let id = args
        .next()
        .and_then(|s| s.to_str()?.parse::<Uuid>().ok())
        .ok_or(io::ErrorKind::InvalidInput)?;
    let base = PathBuf::from(args.next().ok_or(io::ErrorKind::InvalidInput)?);
    let launcher = PathBuf::from(args.next().ok_or(io::ErrorKind::InvalidInput)?);
    if !base.is_absolute() || !launcher.is_absolute() || args.next().is_some() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    if Registry::in_directory(&base).finish(id)? {
        Command::new(launcher).spawn()?;
    }
    Ok(())
}

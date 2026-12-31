//! Host-owned Android application displays independent of the viewing page.
mod adb;
mod adb_install;
mod assets;
mod control;
mod editor;
mod manager;
mod model;
mod packages;
mod server;
mod session;
mod stream;
pub mod usb;
mod wire;
pub mod workspace;

pub use manager::Manager;
pub use model::*;

#[cfg(test)]
mod tests;

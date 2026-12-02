//! Optional download artwork obtained from an authorized file on its owning computer.
#[cfg(windows)]
mod association;
#[cfg(windows)]
mod msi;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub(crate) use windows::application;

pub(crate) fn download(path: &std::path::Path) -> Option<String> {
    #[cfg(windows)]
    return windows::download(path);
    #[cfg(not(windows))]
    {
        let _ = path;
        None
    }
}

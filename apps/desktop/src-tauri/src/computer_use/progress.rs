use super::{ComputerError, Result};
use serde::Serialize;
use std::sync::Mutex;
use tokio::sync::watch;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "phase", rename_all = "camelCase")]
pub(crate) enum InstallProgress {
    Preparing,
    Downloading {
        downloaded: u64,
        #[serde(skip_serializing_if = "Option::is_none")]
        total: Option<u64>,
    },
    Verifying,
    Installing,
    Configuring,
}

pub(super) type Report<'a> = &'a dyn Fn(InstallProgress);

/// One package is shared by all Homes. A GUI joining a silent startup upgrade
/// follows its latest progress while waiting, then rechecks the installed files.
#[derive(Default)]
pub(super) struct PackageDownload(Mutex<Option<watch::Receiver<InstallProgress>>>);

impl PackageDownload {
    pub(super) fn acquire(&self, report: Report<'_>) -> Result<watch::Sender<InstallProgress>> {
        loop {
            let mut updates = {
                let mut active = self.0.lock().map_err(|_| ComputerError::Storage)?;
                match active.as_ref() {
                    Some(receiver) if receiver.has_changed().is_ok() => receiver.clone(),
                    _ => {
                        let (sender, receiver) = watch::channel(InstallProgress::Preparing);
                        *active = Some(receiver);
                        return Ok(sender);
                    }
                }
            };
            // The sender closes on every exit, including failure. Never hold a
            // watch borrow or the coordination mutex when calling the UI.
            loop {
                let progress = *updates.borrow_and_update();
                report(progress);
                if tauri::async_runtime::block_on(updates.changed()).is_err() {
                    break;
                }
            }
        }
    }
}

/// Peer and origin readers both provide chunk lengths. Limit notifications to
/// one per percentage point, or per 256 KiB for a response without a length.
pub(super) fn transfer(report: Report<'_>) -> impl FnMut(usize, Option<u64>) + '_ {
    let mut downloaded = 0u64;
    let mut last = None;
    move |length, total| {
        downloaded = downloaded.saturating_add(length as u64);
        let total = total.filter(|&size| size > 0 && size >= downloaded);
        let step = total.map_or(downloaded / (256 * 1024), |size| {
            downloaded.saturating_mul(100) / size
        });
        if last != Some((step, total)) {
            last = Some((step, total));
            report(InstallProgress::Downloading { downloaded, total });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{cell::RefCell, sync::mpsc, thread, time::Duration};

    #[test]
    fn peer_chunks_include_restored_bytes_and_are_not_counted_again_on_fallback() {
        let events = RefCell::new(Vec::new());
        let report = |progress| events.borrow_mut().push(progress);
        let mut peer = transfer(&report);
        peer(400, Some(1000));
        peer(1, Some(1000));
        peer(99, Some(1000));
        let mut origin = transfer(&report);
        origin(0, Some(1000));
        origin(1000, Some(1000));
        let events = events.borrow();
        assert_eq!(events.len(), 4);
        for (event, downloaded) in events.iter().zip([400, 500, 0, 1000]) {
            assert_eq!(
                *event,
                InstallProgress::Downloading {
                    downloaded,
                    total: Some(1000)
                }
            );
        }
    }

    #[test]
    fn a_gui_opened_mid_upgrade_observes_the_active_download_until_the_guard_drops() {
        let download = PackageDownload::default();
        let owner = download.acquire(&|_| unreachable!()).unwrap();
        let halfway = InstallProgress::Downloading {
            downloaded: 8,
            total: Some(16),
        };
        owner.send_replace(halfway);
        let (send, receive) = mpsc::channel();
        thread::scope(|threads| {
            let waiter = threads.spawn(|| {
                download
                    .acquire(&|update| send.send(update).unwrap())
                    .unwrap()
            });
            let next = || receive.recv_timeout(Duration::from_secs(5)).unwrap();
            assert_eq!(next(), halfway);
            owner.send_replace(InstallProgress::Installing);
            assert_eq!(next(), InstallProgress::Installing);
            assert!(!waiter.is_finished());
            drop(owner);
            drop(waiter.join().unwrap());
        });
        // A subsequent preparation cannot replay a previous operation's bytes.
        let _fresh = download.acquire(&|_| unreachable!()).unwrap();
    }
}

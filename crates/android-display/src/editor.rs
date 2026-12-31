//! The device helper accepts committed UTF-8 over its private stdin. Never put text in
//! command arguments, logs, a clipboard or an externally reachable device socket.
use crate::adb::Process;
use crate::assets::{valid_package, BRIDGE};
use crate::model::{Error, Result};
use crate::server::Server;
use std::io::{Read, Write};
use std::process::Stdio;
use std::sync::mpsc::{self, Receiver, SyncSender};
use std::thread;
use std::time::Duration;

// Every edit reconnects to Android's automation service, even in an existing app_process.
// Allow a delayed acknowledgement without resending text. Stay below the eight-second viewer lease.
const EDIT_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum EditOutcome {
    Rejected,
    Confirmed,
    Unknown,
}

// Once a message has been submitted, a lost or malformed reply can also mean the edit ran.
fn outcome(reply: Option<u8>) -> EditOutcome {
    match reply {
        Some(b'0') => EditOutcome::Rejected,
        Some(b'1') => EditOutcome::Confirmed,
        // The helper explicitly sends '?' for an accepted but unobserved change.
        _ => EditOutcome::Unknown,
    }
}

/// One worker per active viewer. Dropping it closes the ADB transport even if its pipe is stuck.
pub(crate) struct Editor {
    edits: SyncSender<Vec<u8>>,
    replies: Receiver<u8>,
    last_confirmed: Option<u64>,
    _process: Process,
}

impl Editor {
    pub(crate) fn start(server: &Server, package: &str) -> Result<Self> {
        if server.display_id == 0 || !valid_package(package) {
            return Err(Error::Invalid);
        }
        let mut cmd = server.assets.process(BRIDGE);
        cmd.args([
            &server.display_id.to_string(),
            &server.display_name,
            package,
        ])
        .stdin(Stdio::piped());
        let mut process = Process::spawn(&mut cmd)?;
        let mut input = process.0.stdin.take().ok_or(Error::InputUnavailable)?;
        let mut output = process.0.stdout.take().ok_or(Error::InputUnavailable)?;
        let (edits, requests) = mpsc::sync_channel::<Vec<u8>>(1);
        let (results, replies) = mpsc::sync_channel(1);
        thread::spawn(move || {
            for message in requests {
                // The device returns one ASCII byte per edit. No field content leaves Android.
                let mut status = [0];
                if input.write_all(&message).is_err() || output.read_exact(&mut status).is_err() {
                    break;
                }
                if results.send(status[0]).is_err() {
                    break;
                }
            }
        });
        Ok(Self {
            edits,
            replies,
            last_confirmed: None,
            _process: process,
        })
    }

    pub(crate) fn commit(&mut self, text: &str, sequence: u64) -> Result<EditOutcome> {
        let message = edit_message(text, sequence, self.last_confirmed.take());
        self.edits
            .try_send(message)
            .map_err(|_| Error::InputUnavailable)?;
        let result = outcome(self.replies.recv_timeout(EDIT_TIMEOUT).ok());
        if result == EditOutcome::Confirmed {
            self.last_confirmed = Some(sequence);
        }
        Ok(result)
    }
}

// The colon is outside the Base64 alphabet. Only adjacent confirmed edits may continue
// a caret correction. A tap, navigation key, rejected edit or new binding breaks the chain.
fn edit_message(text: &str, sequence: u64, previous: Option<u64>) -> Vec<u8> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let mut line = String::new();
    if previous.is_some_and(|last| last.checked_add(1) == Some(sequence)) {
        line.push(':');
    }
    STANDARD.encode_string(text, &mut line);
    line.push('\n');
    line.into_bytes()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_explicit_acknowledgement_confirms_the_edit() {
        assert_eq!(outcome(Some(b'1')), EditOutcome::Confirmed);
        assert_eq!(outcome(Some(b'0')), EditOutcome::Rejected);
        for reply in [Some(b'?'), Some(0xff), None] {
            assert_eq!(outcome(reply), EditOutcome::Unknown);
        }
    }

    #[test]
    fn only_adjacent_commits_continue_caret_correction() {
        assert_eq!(edit_message("北京", 1, None), b"5YyX5Lqs\n");
        assert_eq!(edit_message("!", 2, Some(1)), b":IQ==\n");
        assert_eq!(edit_message("!", 3, Some(1)), b"IQ==\n");
        assert_eq!(edit_message("!", 3, None), b"IQ==\n");
    }
}

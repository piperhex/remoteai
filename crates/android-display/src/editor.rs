//! The device helper accepts only committed UTF-8 over its private stdin. Never put text in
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

// The first reply also includes starting app_process and loading the Android framework.
// Keep this below the viewer lease without extending waits during normal typing.
const FIRST_EDIT_TIMEOUT: Duration = Duration::from_secs(5);
const EDIT_TIMEOUT: Duration = Duration::from_secs(2);

/// One worker per active viewer. Dropping it closes the ADB transport even if its pipe is stuck.
pub(crate) struct Editor {
    edits: SyncSender<Vec<u8>>,
    replies: Receiver<bool>,
    reply_timeout: Duration,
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
                if !matches!(status[0], b'0' | b'1') || results.send(status[0] == b'1').is_err() {
                    break;
                }
            }
        });
        Ok(Self {
            edits,
            replies,
            reply_timeout: FIRST_EDIT_TIMEOUT,
            _process: process,
        })
    }

    pub(crate) fn commit(&mut self, text: &str) -> Result<bool> {
        // ASCII framing avoids newline translation by Windows adb shell.
        use base64::{engine::general_purpose::STANDARD, Engine};
        let mut message = STANDARD.encode(text).into_bytes();
        message.push(b'\n');
        self.edits
            .try_send(message)
            .map_err(|_| Error::InputUnavailable)?;
        let accepted = self
            .replies
            .recv_timeout(self.reply_timeout)
            .map_err(|_| Error::InputUnavailable)?;
        self.reply_timeout = EDIT_TIMEOUT;
        Ok(accepted)
    }
}

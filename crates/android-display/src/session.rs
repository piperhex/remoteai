use crate::adb::Process;
use crate::control::{self, Controls, RESET_VIDEO};
use crate::editor::{EditOutcome, Editor};
use crate::model::{App, Config, Device, Error, Input, Reader, Reply, Result, Tab};
use crate::server::Server;
use crate::stream::Stream;
use parking_lot::Mutex;
use std::sync::Arc;
use std::thread;
use std::time::Duration;
use uuid::Uuid;

pub(crate) struct Session {
    pub(crate) id: Uuid,
    pub(crate) device: Device,
    pub(crate) app: Arc<App>,
    pub(crate) sdk: u32,
    display_id: u32,
    config: Mutex<Config>,
    stream: Arc<Stream>,
    live: Mutex<Option<Running>>,
}

struct Running {
    audio: Option<Process>,
    editor: Option<Editor>,
    server: Server,
    controls: Controls,
}

impl Running {
    fn binding(&self, binding: Uuid) -> Result<()> {
        (self.controls.binding == Some(binding))
            .then_some(())
            .ok_or(Error::Replaced)
    }

    fn reset(&mut self, binding: Uuid) -> Result<()> {
        self.binding(binding)?;
        control::send(&mut self.server.control, &[RESET_VIDEO])
    }

    fn bind(
        &mut self,
        stream: &Stream,
        binding: Option<Uuid>,
        remote_owner: Option<&str>,
    ) -> Result<()> {
        self.audio = None;
        self.editor = None;
        self.controls.bind(&mut self.server.control, binding)?;
        stream.bind(binding, remote_owner);
        Ok(())
    }

    fn commit(&mut self, package: &str, text: &str, sequence: u64) -> Result<()> {
        if self.editor.is_none() {
            self.editor =
                Some(Editor::start(&self.server, package).map_err(|_| Error::InputUnavailable)?);
        }
        let editor = self.editor.as_mut().ok_or(Error::InputUnavailable)?;
        match editor.commit(text, sequence) {
            Ok(EditOutcome::Confirmed) => Ok(()),
            Ok(EditOutcome::Rejected) => Err(Error::InputUnavailable),
            Ok(EditOutcome::Unknown) => {
                // A late reply belongs to this stream only. A new worker must not bypass the
                // focus barrier, even when the viewer queued more text before the timeout.
                self.editor = None;
                self.controls.require_refocus();
                Ok(())
            }
            Err(error) => {
                self.editor = None;
                Err(error)
            }
        }
    }
}

impl Session {
    pub(crate) fn open(
        device: Device,
        app: Arc<App>,
        config: Config,
        sdk: u32,
    ) -> Result<Arc<Self>> {
        if config.computer_input && !app.supports_computer_input {
            return Err(Error::ComputerInputRequires);
        }
        let (server, socket) = Server::launch(&device.serial, &app.package, config, sdk)?;
        let stream = Arc::new(Stream::default());
        stream.video(socket);
        let session = Arc::new(Self {
            id: Uuid::new_v4(),
            device,
            app,
            sdk,
            display_id: server.display_id,
            config: Mutex::new(config),
            stream,
            live: Mutex::new(Some(Running {
                audio: None,
                editor: None,
                server,
                controls: Controls::default(),
            })),
        });
        Self::watch(&session);
        Ok(session)
    }

    /// A lost browser or network must not leave audio capture or a held pointer running.
    fn watch(session: &Arc<Self>) {
        let weak = Arc::downgrade(session);
        thread::spawn(move || loop {
            thread::sleep(Duration::from_secs(2));
            let Some(current) = weak.upgrade() else { break };
            if current.stream.ended() {
                current.stop();
                break;
            }
            if let Some(binding) = current.stream.expired() {
                // A new binding may already have replaced the expired one.
                let _ = current.detach(binding);
            }
        });
    }

    pub(crate) fn snapshot(&self) -> Tab {
        Tab {
            id: self.id,
            app: self.app.clone(),
            serial: self.device.serial.clone(),
            config: *self.config.lock(),
            display_id: self.display_id,
            connected: !self.stream.ended(),
            device_reconnected: false,
            supports_pinch: true,
        }
    }

    pub(crate) fn attach(&self, audio: bool, remote_owner: Option<&str>) -> Result<Uuid> {
        let mut guard = self.live.lock();
        let running = guard.as_mut().ok_or(Error::Disconnected)?;
        let binding = Uuid::new_v4();
        running.bind(&self.stream, Some(binding), remote_owner)?;
        running.reset(binding)?;
        if audio && self.app.audio {
            running.audio = running.server.assets.playback(&self.app.package).ok();
            match running
                .audio
                .as_mut()
                .and_then(|process| process.0.stdout.take())
            {
                Some(pipe) => self.stream.audio(binding, pipe),
                None => {
                    self.stream.pcm(binding, &[]);
                }
            }
        }
        Ok(binding)
    }

    pub(crate) fn detach(&self, binding: Uuid) -> Result<()> {
        let mut guard = self.live.lock();
        if let Some(running) = guard
            .as_mut()
            .filter(|r| r.controls.binding == Some(binding))
        {
            running.bind(&self.stream, None, None)?;
        }
        Ok(())
    }

    pub(crate) fn bound(&self, binding: Uuid) -> bool {
        self.stream.bound(binding, None)
    }

    pub(crate) fn read(&self, reader: Reader) -> Result<Vec<u8>> {
        let (batch, request_key) = self.stream.read(reader)?;
        if request_key {
            self.reset(reader.binding)?;
        }
        Ok(batch)
    }

    pub(crate) fn reset(&self, binding: Uuid) -> Result<()> {
        self.live
            .lock()
            .as_mut()
            .ok_or(Error::Disconnected)?
            .reset(binding)
    }

    pub(crate) fn input(
        &self,
        binding: Uuid,
        remote_owner: Option<&str>,
        batch: (u64, &[Input]),
    ) -> Result<Reply> {
        let mut guard = self.live.lock();
        let running = guard.as_mut().ok_or(Error::Disconnected)?;
        // Serialize the owner/lease check with both reattachment and the control write.
        if !self.stream.bound(binding, remote_owner) {
            return Err(Error::Replaced);
        }
        let edit = running
            .controls
            .input(&mut running.server.control, binding, batch)?;
        if let Some(text) = edit {
            if !self.config.lock().computer_input {
                return Err(Error::Invalid);
            }
            running.commit(&self.app.package, text, batch.0)?;
        }
        Ok(running.controls.reply(batch.1))
    }

    pub(crate) fn resize(&self, width: u16, height: u16, fit: bool) -> Result<()> {
        let mut guard = self.live.lock();
        let running = guard.as_mut().ok_or(Error::Disconnected)?;
        let mut config = self.config.lock();
        let next = Config {
            width,
            height,
            fit,
            ..*config
        };
        next.validate()?;
        if width != config.width || height != config.height {
            control::resize(&mut running.server.control, width, height)?;
        }
        *config = next;
        Ok(())
    }

    pub(crate) fn stop(&self) {
        self.stream.end();
        let running = self.live.lock().take();
        drop(running);
    }
}

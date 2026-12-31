use crate::adb_install::Installer;
use crate::assets::Catalog;
use crate::packages::{self, Uploads};
use crate::session::Session;
use crate::{adb, model::*};
use base64::{engine::general_purpose::STANDARD, Engine};
use parking_lot::Mutex;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use uuid::Uuid;

#[derive(Default)]
struct Registry {
    installer: Installer,
    sessions: Mutex<Vec<Arc<Session>>>,
    catalogs: Mutex<HashMap<String, Arc<Catalog>>>,
    catalog_load: Mutex<()>,
    uploads: Uploads,
    managing: Mutex<HashSet<String>>,
    // Only lifecycle operations serialize. Reads, input and device polling never wait on ADB launch.
    lifecycle: Mutex<()>,
    stopping: AtomicBool,
}

/// Share this handle between local IPC and the authenticated remote GUI request worker.
#[derive(Clone, Default)]
pub struct Manager(Arc<Registry>);

impl Manager {
    fn find(&self, id: Uuid) -> Result<Arc<Session>> {
        self.0
            .sessions
            .lock()
            .iter()
            .find(|session| session.id == id)
            .cloned()
            .ok_or(Error::Closed)
    }

    fn state(&self) -> State {
        let (mut devices, device_error, adb_install) = match adb::devices() {
            Ok(devices) => (devices, None, None),
            Err(error) => {
                let install = (error == Error::AdbMissing)
                    .then(|| self.0.installer.status())
                    .flatten();
                (Vec::new(), Some(error.to_string()), install)
            }
        };
        if device_error.is_none() {
            self.0.catalogs.lock().retain(|serial, _| {
                devices
                    .iter()
                    .any(|device| device.serial == *serial && device.status == DeviceStatus::Online)
            });
        }
        let tabs = self.0.sessions.lock().clone();
        // Keep a selected offline tab addressable even if another phone is still online.
        for session in &tabs {
            if !devices
                .iter()
                .any(|item| item.serial == session.device.serial)
            {
                devices.push(Device {
                    status: DeviceStatus::Offline,
                    ..session.device.clone()
                });
            }
        }
        let sessions = tabs
            .iter()
            .map(|session| {
                let mut tab = session.snapshot();
                tab.device_reconnected = !tab.connected && session.device.reconnected(&devices);
                tab
            })
            .collect();
        State {
            devices,
            device_error,
            adb_install,
            sessions,
        }
    }

    fn catalog(&self, serial: &str, refresh: bool) -> Result<Arc<Catalog>> {
        let _load = self.0.catalog_load.lock();
        self.check_running()?;
        if !refresh {
            if let Some(catalog) = self.0.catalogs.lock().get(serial).cloned() {
                return Ok(catalog);
            }
        }
        let catalog = Arc::new(Catalog::read(serial)?);
        self.0
            .catalogs
            .lock()
            .insert(serial.to_owned(), catalog.clone());
        Ok(catalog)
    }

    fn open(&self, serial: String, package: String, config: Config) -> Result<Tab> {
        config.validate()?;
        let _launch = self.0.lifecycle.lock();
        self.check_running()?;
        self.ensure_idle(&serial)?;
        let existing = self
            .0
            .sessions
            .lock()
            .iter()
            .find(|session| session.device.serial == serial && session.app.package == package)
            .cloned();
        if let Some(session) = existing {
            return Ok(session.snapshot());
        }
        let device = adb::online(&serial)?;
        let catalog = self.catalog(&serial, false)?;
        let app = catalog
            .apps
            .iter()
            .find(|app| app.package == package)
            .ok_or(Error::Unavailable)?;
        let session = Session::open(device, app.clone(), config, catalog.sdk)?;
        let tab = session.snapshot();
        self.0.sessions.lock().push(session);
        Ok(tab)
    }

    fn restart(&self, id: Uuid, config: Config) -> Result<Tab> {
        config.validate()?;
        let _launch = self.0.lifecycle.lock();
        self.check_running()?;
        let original = self.find(id)?;
        self.ensure_idle(&original.device.serial)?;
        if config.computer_input && !original.app.supports_computer_input {
            return Err(Error::ComputerInputRequires);
        }
        let device = adb::online(&original.device.serial)?;
        original.stop();
        // Keep the disconnected tab available for retry if a new encoder cannot start.
        let next = Session::open(device, original.app.clone(), config, original.sdk)?;
        let tab = next.snapshot();
        let mut sessions = self.0.sessions.lock();
        let entry = sessions
            .iter_mut()
            .find(|item| item.id == id)
            .ok_or(Error::Closed)?;
        *entry = next;
        Ok(tab)
    }

    fn close(&self, id: Uuid) {
        let _launch = self.0.lifecycle.lock();
        if let Ok(session) = self.find(id) {
            self.0.sessions.lock().retain(|item| item.id != id);
            session.stop();
        }
    }

    fn disconnect(&self, serial: &str) -> Result<()> {
        let _launch = self.0.lifecycle.lock();
        self.ensure_idle(serial)?;
        if self
            .0
            .sessions
            .lock()
            .iter()
            .any(|session| session.device.serial == serial)
        {
            return Err(Error::Busy);
        }
        adb::disconnect(serial)?;
        self.0.catalogs.lock().remove(serial);
        Ok(())
    }

    fn ensure_idle(&self, serial: &str) -> Result<()> {
        if self.0.managing.lock().contains(serial) {
            return Err(Error::Unavailable);
        }
        Ok(())
    }

    // Never hold the global lifecycle lock across a phone's installation confirmation.
    fn manage(&self, serial: &str, work: impl FnOnce() -> Result<()>) -> Result<()> {
        {
            let _launch = self.0.lifecycle.lock();
            self.check_running()?;
            if !self.0.managing.lock().insert(serial.to_owned()) {
                return Err(Error::Unavailable);
            }
        }
        let result = work();
        // A catalog read started during the operation must not repopulate an invalidated cache.
        if matches!(
            result,
            Ok(()) | Err(Error::PackageUnknown | Error::Unavailable)
        ) {
            let _load = self.0.catalog_load.lock();
            self.0.catalogs.lock().remove(serial);
        }
        self.0.managing.lock().remove(serial);
        result
    }

    fn begin_install(&self, serial: String, user: u32, size: u64) -> Result<Reply> {
        if self
            .0
            .catalogs
            .lock()
            .get(&serial)
            .and_then(|catalog| catalog.user)
            != Some(user)
        {
            return Err(Error::Unavailable);
        }
        packages::check_target(&serial, user)?;
        let _launch = self.0.lifecycle.lock();
        self.check_running()?;
        self.ensure_idle(&serial)?;
        let upload = self.0.uploads.begin(serial, user, size)?;
        Ok(Reply::Upload { upload })
    }

    fn uninstall(&self, serial: &str, user: u32, package: &str) -> Result<()> {
        let catalog = self
            .0
            .catalogs
            .lock()
            .get(serial)
            .cloned()
            .ok_or(Error::Unavailable)?;
        packages::check_app(&catalog, user, package)?;
        self.manage(serial, || {
            packages::uninstall(serial, user, package)?;
            // Preserve tabs, including detached ones, if Android refuses to uninstall.
            let id = self
                .0
                .sessions
                .lock()
                .iter()
                .find(|s| s.device.serial == serial && s.app.package == package)
                .map(|s| s.id);
            if let Some(id) = id {
                self.close(id);
            }
            Ok(())
        })
    }

    fn check_running(&self) -> Result<()> {
        if self.0.stopping.load(Ordering::Acquire) {
            Err(Error::Closed)
        } else {
            Ok(())
        }
    }

    /// Verify the viewer still has a live video lease before a workspace commits a move.
    pub fn bound(&self, id: Uuid, binding: Uuid) -> bool {
        self.find(id).is_ok_and(|session| session.bound(binding))
    }

    /// Binary local transport avoids base64 and JSON for the high-frequency media stream.
    pub fn read(&self, reader: Reader) -> Result<Vec<u8>> {
        self.find(reader.id)?.read(reader)
    }

    /// Blocking entry point. Hosts must call from a worker thread.
    pub fn request(&self, request: Request) -> Result<Reply> {
        self.request_from(request, None)
    }

    /// A relayed viewer belongs to the authenticated connection supplied by the host.
    /// Its windows live on the viewing computer, outside the host's local workspace.
    pub fn request_from(&self, request: Request, remote_owner: Option<&str>) -> Result<Reply> {
        if remote_owner.is_some_and(|owner| owner.is_empty() || owner.len() > 512) {
            return Err(Error::Invalid);
        }
        self.check_running()?;
        match request {
            Request::State => return Ok(Reply::State(self.state())),
            Request::InstallAdb {} => self.0.installer.start()?,
            Request::Apps {
                serial,
                offset,
                refresh,
            } => {
                return self
                    .catalog(&serial, refresh && offset == 0)
                    .map(|catalog| Reply::Apps(catalog.page(offset)));
            }
            Request::Connect { address } => adb::connect(&address, None)?,
            Request::BeginInstall { serial, user, size } => {
                return self.begin_install(serial, user, size)
            }
            Request::WriteInstall {
                upload,
                offset,
                data,
            } => self.0.uploads.write(upload, offset, data)?,
            Request::CancelInstall { upload } => self.0.uploads.cancel(upload),
            Request::FinishInstall { upload } => {
                let file = self.0.uploads.take(upload)?;
                self.manage(&file.serial, || file.install())?;
            }
            Request::Uninstall {
                serial,
                user,
                package,
            } => self.uninstall(&serial, user, &package)?,
            Request::Pair { address, code } => adb::connect(&address, Some(&code))?,
            Request::Disconnect { serial } => self.disconnect(&serial)?,
            Request::Open {
                serial,
                package,
                config,
            } => return self.open(serial, package, config).map(Reply::Tab),
            Request::Restart { id, config } => return self.restart(id, config).map(Reply::Tab),
            Request::Close { id } => self.close(id),
            Request::Resize {
                id,
                width,
                height,
                fit,
            } => {
                let session = self.find(id)?;
                session.resize(width, height, fit)?;
                return Ok(Reply::Tab(session.snapshot()));
            }
            Request::Attach { id, audio } => {
                return Ok(Reply::Viewer {
                    binding: self.find(id)?.attach(audio, remote_owner)?,
                })
            }
            Request::Detach { id, binding } => self.find(id)?.detach(binding)?,
            Request::Reset { id, binding } => self.find(id)?.reset(binding)?,
            Request::Input {
                id,
                binding,
                sequence,
                events,
            } => {
                return self
                    .find(id)?
                    .input(binding, remote_owner, (sequence, &events))
            }
            Request::Read { reader } => {
                return Ok(Reply::Media {
                    data: STANDARD.encode(self.read(reader)?),
                })
            }
        }
        Ok(Reply::Done)
    }

    /// Only call on definitive application exit, never on page changes or minimization.
    pub fn shutdown(&self) {
        self.0.stopping.store(true, Ordering::Release);
        let _launch = self.0.lifecycle.lock();
        // Let in-flight catalog helpers remove their unique device files before process exit.
        let _load = self.0.catalog_load.lock();
        self.0.catalogs.lock().clear();
        self.0.uploads.clear();
        let sessions = std::mem::take(&mut *self.0.sessions.lock());
        std::thread::scope(|scope| {
            for session in sessions {
                scope.spawn(move || session.stop());
            }
        });
    }
}

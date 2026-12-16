//! Stable storage for the desktop data location, outside every selectable Home.
pub mod copy;
mod history;
mod identity;
mod migration;
#[cfg(test)]
mod tests;

use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io,
    path::{Path, PathBuf},
    process::Command,
};
use uuid::Uuid;

pub const IDENTIFIER: &str = "dev.codex.switch";
const LOCATION: &str = "location.json";
pub const HELPER: &str = "remoteai-home-migrator";

#[derive(Clone, Serialize, Deserialize)]
pub struct PreviousHome {
    pub id: Uuid,
    pub path: PathBuf,
}

#[derive(Clone, Serialize, Deserialize)]
struct Request {
    id: Uuid,
    target: PathBuf,
    copy: bool,
}

#[derive(Serialize, Deserialize)]
pub struct Location {
    pub current: PathBuf,
    pub history: Vec<PreviousHome>,
    pub failed: bool,
    pending: Option<Request>,
    active_id: Option<Uuid>,
}

pub struct Registry {
    default: PathBuf,
    control: PathBuf,
}

pub struct Programs {
    pub migrator: PathBuf,
    pub desktop: PathBuf,
}

pub struct Session {
    pub home: PathBuf,
    pub previous: Vec<PathBuf>,
    _lease: File,
}

pub fn plain(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        let value = path.to_string_lossy();
        if let Some(rest) = value.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{rest}"));
        }
        if let Some(rest) = value.strip_prefix(r"\\?\") {
            return PathBuf::from(rest);
        }
    }
    path.to_owned()
}

fn invalid() -> io::Error {
    io::ErrorKind::InvalidInput.into()
}

fn save(path: &Path, value: &impl Serialize) -> io::Result<()> {
    let mut temp = tempfile::NamedTempFile::new_in(path.parent().ok_or_else(invalid)?)?;
    serde_json::to_writer(temp.as_file_mut(), value)?;
    temp.as_file().sync_all()?;
    temp.persist(path)?;
    Ok(())
}

fn overlaps(a: &Path, b: &Path) -> bool {
    a.starts_with(b) || b.starts_with(a)
}

impl Registry {
    pub fn system() -> io::Result<Self> {
        Ok(Self::in_directory(&dirs::data_dir().ok_or_else(invalid)?))
    }

    pub fn in_directory(base: &Path) -> Self {
        Self {
            default: base.join(IDENTIFIER),
            control: base.join("dev.codex.switch.home-location"),
        }
    }

    fn file(&self, name: &str) -> io::Result<File> {
        fs::create_dir_all(&self.control)?;
        File::options()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(self.control.join(name))
    }

    fn guard(&self) -> io::Result<File> {
        let file = self.file("change.lock")?;
        file.lock()?;
        Ok(file)
    }

    pub fn location(&self) -> io::Result<Location> {
        match fs::read(self.control.join(LOCATION)) {
            Ok(data) => Ok(serde_json::from_slice(&data)?),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Location {
                current: self.default.clone(),
                failed: false,
                history: vec![],
                pending: None,
                active_id: None,
            }),
            Err(e) => Err(e),
        }
    }

    pub fn helper_home(&self) -> io::Result<PathBuf> {
        let state = self.location()?;
        if state.pending.is_some() {
            return Err(io::ErrorKind::WouldBlock.into());
        }
        state.check_active()?;
        Ok(state.current)
    }

    fn save(&self, location: &Location) -> io::Result<()> {
        save(&self.control.join(LOCATION), location)
    }

    /// A process launched manually during migration cannot open the old data.
    /// A pending request also recovers if the machine stopped before the helper ran.
    pub fn start(&self, programs: &Programs) -> io::Result<Option<Session>> {
        let _guard = self.guard()?;
        let state = self.location()?;
        if let Some(job) = &state.pending {
            self.spawn(job, programs)?;
            return Ok(None);
        }
        state.check_active()?;
        let lease = self.file("runtime.lock")?;
        lease.lock_shared()?;
        Ok(Some(Session {
            home: state.current,
            previous: state.history.into_iter().map(|home| home.path).collect(),
            _lease: lease,
        }))
    }

    fn spawn(&self, job: &Request, programs: &Programs) -> io::Result<()> {
        Command::new(&programs.migrator)
            .arg(job.id.to_string())
            .arg(self.control.parent().ok_or_else(invalid)?)
            .arg(&programs.desktop)
            .spawn()?;
        Ok(())
    }

    pub fn request(&self, target: &Path, copy: bool, programs: &Programs) -> io::Result<()> {
        let _guard = self.guard()?;
        let mut state = self.location()?;
        if state.pending.is_some() {
            return Err(io::ErrorKind::WouldBlock.into());
        }
        let target = self.validate(&state, target)?;
        state.check_active()?;
        let job = Request {
            id: Uuid::new_v4(),
            target,
            copy,
        };
        state.pending = Some(job.clone());
        state.failed = false;
        self.save(&state)?;
        if let Err(e) = self.spawn(&job, programs) {
            state.pending = None;
            self.save(&state)?;
            return Err(e);
        }
        Ok(())
    }
}

impl Location {
    fn check_active(&self) -> io::Result<()> {
        if self
            .active_id
            .is_some_and(|id| !migration::published(&self.current, id))
        {
            return Err(io::ErrorKind::NotFound.into());
        }
        Ok(())
    }
}

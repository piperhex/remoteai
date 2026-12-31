use super::{
    super::{network, remotes, validate_branch},
    access, auth, command, GitError, Host, Job, ProjectJobs, Reply, Result, Task,
};
use crate::codex_gui::{platform::execution_path, project_entries::paths};
use std::{
    fs,
    io::ErrorKind,
    path::{Component, Path, PathBuf},
    sync::{Arc, RwLock},
};

const BAD_DIRECTORY: GitError = GitError::Sync("client.gitProject.directoryError");
const NOT_EMPTY: GitError = GitError::Sync("client.gitProject.notEmpty");

pub(super) struct Target {
    pub(super) path: PathBuf,
    created: bool,
    // Keep the reservation through Drop, including cleanup of an empty directory.
    _checkout: Arc<PathBuf>,
}

fn target_path(cwd: &str) -> Result<PathBuf> {
    let path = Path::new(cwd);
    if !path.is_absolute()
        || cwd.chars().any(char::is_control)
        || path.components().any(|part| {
            matches!(part, Component::ParentDir) || part.as_os_str().eq_ignore_ascii_case(".git")
        })
    {
        return Err(BAD_DIRECTORY);
    }
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or(BAD_DIRECTORY)?;
    let parent = path
        .parent()
        .and_then(|parent| parent.to_str())
        .ok_or(BAD_DIRECTORY)?;
    let parent = paths::root(parent).map_err(|_| BAD_DIRECTORY)?;
    if parent
        .components()
        .any(|p| p.as_os_str().eq_ignore_ascii_case(".git"))
    {
        return Err(BAD_DIRECTORY);
    }
    paths::child(&parent, name).map_err(|_| BAD_DIRECTORY)
}

fn verify_empty(path: &Path) -> Result<()> {
    let parent = path.parent().ok_or(BAD_DIRECTORY)?;
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or(BAD_DIRECTORY)?;
    let actual = paths::resolve(parent, name).map_err(|_| BAD_DIRECTORY)?;
    if actual != path || !actual.is_dir() {
        return Err(BAD_DIRECTORY);
    }
    if fs::read_dir(path)
        .map_err(|_| BAD_DIRECTORY)?
        .next()
        .is_some()
    {
        return Err(NOT_EMPTY);
    }
    remotes::require_project(path)
}

impl Target {
    pub(super) fn prepare(
        cwd: &str,
        task: &Task,
        guard: &RwLock<access::Checkouts>,
    ) -> Result<Self> {
        let path = target_path(cwd)?;
        let parent = path.parent().ok_or(BAD_DIRECTORY)?;
        match task {
            Task::Init { branch } => validate_branch(parent, branch)?,
            Task::Clone {
                connection, depth, ..
            } => {
                connection.validate()?;
                if depth.is_some_and(|count| !(1..=1_000_000).contains(&count)) {
                    return Err(GitError::Sync("client.gitSync.invalidDepth"));
                }
            }
            _ => return Err(GitError::Operation),
        }
        let checkout = access::reserve_checkout(guard, &path)?;
        Ok(Self {
            path,
            created: false,
            _checkout: checkout,
        })
    }

    pub(super) fn create_dir(&mut self) -> Result<()> {
        self.created = match fs::create_dir(&self.path) {
            Ok(()) => true,
            Err(error) if error.kind() == ErrorKind::AlreadyExists => false,
            Err(_) => return Err(BAD_DIRECTORY),
        };
        verify_empty(&self.path)
    }

    pub(super) fn checkout(mut self, task: Task, jobs: &ProjectJobs, job: &Job) -> Result<Reply> {
        // Directory selection, task admission and lock acquisition are separated in time.
        verify_empty(&self.path)?;
        let mut save_failed = false;
        let mut partial = false;
        match task {
            Task::Init { branch } => {
                remotes::init(&self.path, &branch)?;
            }
            Task::Clone {
                connection,
                depth,
                recursive,
                remember,
            } => {
                let mut git = network::command(&self.path, true, true);
                let login = jobs.resolve(connection)?;
                login.configure(&mut git)?;
                git.args(["clone", "--no-local", "--progress", "--origin", "origin"]);
                if let Some(count) = depth {
                    git.args(["--depth", &count.to_string()]);
                }
                git.args(["--", login.url(), "."]);
                if let Some(trust) = command::transfer(git, job)? {
                    return Ok(trust);
                }
                if remember {
                    save_failed = login.save(&self.path).is_err();
                }
                // The main checkout already exists. Re-cloning would fail and conceal the usable project.
                partial = recursive && submodules(&self.path, job).is_err();
            }
            _ => return Err(GitError::Operation),
        }
        self.created = false;
        Ok(Reply::Created {
            cwd: execution_path(&self.path),
            save_failed,
            partial,
        })
    }
}

impl Drop for Target {
    fn drop(&mut self) {
        if self.created {
            // Only remove our own empty directory. A partial checkout or new user files must survive.
            let _ = fs::remove_dir(&self.path);
        }
    }
}

fn submodules(root: &Path, job: &Job) -> Result<()> {
    if !root.join(".gitmodules").is_file() {
        return Ok(());
    }
    job.progress(super::Phase::Submodules, None, None);
    // Submodule URLs come from the repository. Never forward the parent's credentials to them.
    let mut git = network::command(root, true, true);
    git.args([
        "submodule",
        "update",
        "--init",
        "--recursive",
        "--checkout",
        "--progress",
    ])
    .env(
        "GIT_SSH_COMMAND",
        "ssh -o BatchMode=yes -o StrictHostKeyChecking=yes",
    );
    match command::transfer(git, job) {
        Ok(None) => Ok(()),
        _ => Err(GitError::Sync("client.gitProject.partial")),
    }
}

impl Host {
    pub(super) fn test(
        &self,
        cwd: &str,
        connection: auth::Connection,
        remote: Option<String>,
        job: &Job,
    ) -> Result<Reply> {
        let login = self.jobs.resolve(connection)?;
        let dir = tempfile::tempdir().map_err(|_| BAD_DIRECTORY)?;
        let mut git = network::command(dir.path(), true, true);
        login.configure(&mut git)?;
        git.args(["ls-remote", "--", login.url(), "HEAD"]);
        if let Some(trust) = command::transfer(git, job)? {
            return Ok(trust);
        }
        if let Some(name) = remote {
            super::access::with_guard(&self.guard, super::Access::Write, Some(cwd), |_| {
                job.check()?;
                let root = auth::matching_remote(cwd, &name, login.url())?;
                login.save(&root)
            })?;
        }
        Ok(Reply::Verified)
    }
}

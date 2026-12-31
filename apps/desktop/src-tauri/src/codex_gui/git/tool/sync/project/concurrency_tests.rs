use super::*;
use crate::codex_gui::{
    git::{self, tool, tool::tests::Repo, GitRequest, GitState},
    platform::execution_path,
};
use serde_json::json;
use std::{
    io::{ErrorKind, Read},
    net::{TcpListener, TcpStream},
    path::Path,
    sync::mpsc,
    thread,
};

const WAIT: Duration = Duration::from_secs(15);

fn status(lock: &RwLock<access::Checkouts>, path: &Path) -> Result<git::GitStatus> {
    GitRequest::Status {
        cwd: execution_path(path),
        include_worktrees: false,
        include_remote_branches: false,
    }
    .guarded(lock, path)
}

fn read_other(lock: &RwLock<access::Checkouts>, repo: &Repo) -> Result<()> {
    assert_eq!(status(lock, &repo.0)?.changed_files, 1);
    let diff = tool::Request::Diff {
        cwd: execution_path(&repo.0),
        path: "one.txt".into(),
        commit: None,
        scope: None,
    }
    .guarded(lock, tool::execute)?;
    let value = serde_json::to_string(&diff).unwrap();
    assert!(value.contains("+new content"), "{value}");
    Ok(())
}

/// Leave the TLS handshake open so that success depends on Git admission,
/// not on a sleep racing with a fast connection or an early clone error.
fn wait_for_clone(listener: &TcpListener, job: &Job) -> TcpStream {
    listener.set_nonblocking(true).unwrap();
    let start = Instant::now();
    loop {
        match listener.accept() {
            Ok((mut socket, _)) => {
                socket.set_nonblocking(false).unwrap();
                socket.set_read_timeout(Some(WAIT)).unwrap();
                socket.read_exact(&mut [0; 1]).unwrap();
                return socket;
            }
            Err(error) if error.kind() == ErrorKind::WouldBlock => {}
            Err(error) => panic!("loopback listener: {error}"),
        }
        assert!(
            start.elapsed() < WAIT && job.pending(),
            "clone did not connect"
        );
        thread::sleep(Duration::from_millis(10));
    }
}

fn start_clone(state: &GitState, listener: &TcpListener, path: &Path) -> String {
    let url = format!("https://{}/repo.git", listener.local_addr().unwrap());
    let request: Request = serde_json::from_value(json!({
        "action":"startProject",
        "task":{"kind":"clone", "recursive":true, "remember":false,
            "connection":{"url":url, "identity":{"method":"system"}}}
    }))
    .unwrap();
    let reply = request
        .project(
            execution_path(path),
            state.1.clone(),
            Arc::default(),
            state.0.clone(),
        )
        .unwrap();
    let Response::Project {
        reply: Reply::Started { job },
    } = reply
    else {
        panic!("missing job");
    };
    job
}

#[test]
fn slow_clone_admits_other_status_and_diff_and_remains_cancellable() {
    let repo = Repo::new(true);
    repo.write("one.txt", "new content\n");
    let state = GitState::default();
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("slow");
    let id = start_clone(&state, &listener, &path);
    let job = state.1.lookup(&id).unwrap();
    let socket = wait_for_clone(&listener, &job);
    let lock = &state.0;
    thread::scope(|scope| {
        let (send, done) = mpsc::channel();
        let target = &path;
        let started = Instant::now();
        scope.spawn(move || {
            let other = read_other(lock, &repo);
            let same = status(lock, target);
            send.send((other, same)).unwrap();
        });
        let result = done.recv_timeout(WAIT);
        eprintln!("status + diff during clone: {:?}", started.elapsed());
        let reply = state.1.status(&id, true).unwrap();
        assert!(matches!(reply, Reply::Running { .. }));
        let (other, same) = result.expect("unrelated operations blocked by clone");
        other.unwrap();
        assert!(matches!(same, Err(GitError::Locked)));
    });
    let started = Instant::now();
    while job.pending() {
        assert!(started.elapsed() < WAIT, "cancel did not stop clone");
        thread::sleep(Duration::from_millis(10));
    }
    assert!(matches!(state.1.status(&id, false).unwrap(),
        Reply::Failed { message } if message == "client.gitProject.cancelled"));
    drop(socket);
    let _released =
        access::reserve_checkout(lock, &dir.path().canonicalize().unwrap().join("slow")).unwrap();
}

#[test]
fn linked_worktrees_outside_a_checkout_share_its_reservation() {
    let repo = Repo::new(true);
    let other = Repo::new(true);
    let dir = tempfile::tempdir().unwrap();
    let linked = dir.path().join("linked");
    repo.git(&["worktree", "add", "--detach", &execution_path(&linked)]);
    let nested = linked.join("subdir");
    std::fs::create_dir(&nested).unwrap();
    let lock = RwLock::default();
    let cwd = execution_path(&nested);
    let guard = access::reserve_checkout(&lock, &repo.0).unwrap();
    assert!(matches!(status(&lock, &linked), Err(GitError::Locked)));
    for mode in [Access::Read, Access::Write] {
        let result = access::with_guard(&lock, mode, Some(&cwd), |_| Ok(()));
        assert!(matches!(result, Err(GitError::Locked)));
    }
    let sibling = execution_path(&other.0);
    access::with_guard(&lock, Access::Write, Some(&sibling), |_| Ok(())).unwrap();
    drop(guard);
    let _other = access::reserve_checkout(&lock, &other.0).unwrap();
    status(&lock, &nested).unwrap();
    access::with_guard(&lock, Access::Write, Some(&cwd), |_| Ok(())).unwrap();
}

#[test]
fn creating_or_moving_a_worktree_cannot_write_into_a_reserved_checkout() {
    let repo = Repo::new(true);
    let cwd = execution_path(&repo.0);
    let base = repo.0.with_file_name(format!(
        "{}.worktrees",
        repo.0.file_name().unwrap().to_string_lossy()
    ));
    let lock = RwLock::default();
    let _guard = access::reserve_checkout(&lock, &base).unwrap();
    let request = GitRequest::CreateWorktree {
        cwd: cwd.clone(),
        branch: "feature".into(),
    };
    assert!(matches!(
        request.guarded(&lock, &base),
        Err(GitError::Locked)
    ));
    for request in [
        json!({"action":"newTree","branch":"feature","base":"HEAD","existing":false}),
        json!({"action":"manageTree","operation":"move","name":"feature","path":cwd,"head":"HEAD"}),
    ] {
        let operation: tool::Request = serde_json::from_value(json!({
            "operation": "workspace", "cwd": cwd, "request": request,
        }))
        .unwrap();
        let result = operation.guarded(&lock, |_| panic!("unprotected destination"));
        assert!(matches!(result, Err(GitError::Locked)));
    }
    assert!(!base.exists());
}

#[test]
fn legacy_clone_reserves_its_tree_but_not_siblings_and_releases_on_error() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let target = root.join("repo");
    let child = target.join("module");
    let sibling = root.join("repo-other");
    std::fs::create_dir_all(&child).unwrap();
    std::fs::create_dir(&sibling).unwrap();
    let lock = RwLock::default();
    let request: tool::Request = serde_json::from_value(json!({
        "operation":"sync","cwd":execution_path(&target),
        "request":{"action":"clone","url":"https://example.org/repo.git","recursive":true}
    }))
    .unwrap();
    assert_eq!(request.access(), Access::Checkout);
    let result = request.guarded(&lock, |_| {
        assert!(lock.try_write().is_ok(), "clone retained the global lock");
        let _other = access::reserve_checkout(&lock, &sibling)?;
        for path in [&target, &root, &child] {
            assert!(matches!(
                access::reserve_checkout(&lock, path),
                Err(GitError::Locked)
            ));
            for mode in [Access::Read, Access::Write] {
                let cwd = execution_path(&path.join("."));
                let result = access::with_guard(&lock, mode, Some(&cwd), |_| Ok(()));
                assert!(matches!(result, Err(GitError::Locked)));
            }
        }
        Err(GitError::Network)
    });
    assert!(matches!(result, Err(GitError::Network)));
    let _again = access::reserve_checkout(&lock, &target).unwrap();
}

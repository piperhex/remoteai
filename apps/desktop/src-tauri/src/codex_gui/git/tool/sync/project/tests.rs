use super::*;
use crate::codex_gui::platform::execution_path;
use serde_json::json;
use std::fs;

fn host() -> Host {
    Host {
        jobs: Arc::default(),
        activity: Arc::default(),
        guard: Arc::default(),
    }
}

fn init() -> Task {
    Task::Init {
        branch: "main".into(),
    }
}

#[test]
fn new_project_accepts_an_empty_folder_or_a_new_child_and_never_overwrites() {
    let dir = tempfile::tempdir().unwrap();
    let host = host();
    for name in ["空目录", "new project"] {
        let path = dir.path().join(name);
        if name == "空目录" {
            fs::create_dir(&path).unwrap();
        }
        let cwd = execution_path(&path);
        let value = host.run(&cwd, init(), &Job::default()).unwrap();
        assert!(matches!(
            value,
            Reply::Created {
                save_failed: false,
                ..
            }
        ));
        assert!(path.join(".git").is_dir());
        assert_eq!(
            super::super::output(&path, &["symbolic-ref", "--short", "HEAD"]).unwrap(),
            "main"
        );
        assert!(host.run(&cwd, init(), &Job::default()).is_err());
        let nested = path.join("child");
        assert!(host
            .run(&execution_path(&nested), init(), &Job::default())
            .is_err());
        assert!(!nested.exists());
    }
    let file = dir.path().join("keep");
    fs::write(&file, "keep").unwrap();
    assert!(host
        .run(&execution_path(dir.path()), init(), &Job::default())
        .is_err());
    assert_eq!(fs::read_to_string(file).unwrap(), "keep");
    assert!(!dir.path().join(".git").exists());
}

#[test]
fn malformed_or_private_inputs_do_not_create_a_directory() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("child");
    let cwd = execution_path(&path);
    for url in [
        "file:///tmp/a",
        "ext::unsafe",
        "http://example.org/repo",
        "https://secret@example.org/repo",
        "https://u:pw@example.org/repo",
        "-x",
        "git@-x:r",
    ] {
        let task = serde_json::from_value(json!({"kind":"clone","connection":{"url":url,
            "identity":{"method":"system"}}, "recursive":false,"remember":false}))
        .unwrap();
        assert!(host().run(&cwd, task, &Job::default()).is_err());
        assert!(!path.exists());
    }
    for bad in ["relative", "../test", ".git", "..", "CON", "bad:name"] {
        let invalid = if bad == "relative" {
            bad.to_owned()
        } else {
            execution_path(&dir.path().join(bad))
        };
        assert!(
            host().run(&invalid, init(), &Job::default()).is_err(),
            "{bad}"
        );
    }
}

#[test]
fn secret_never_appears_in_command_arguments_replies_or_git_configuration() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let cwd = execution_path(&root);
    let host = host();
    host.run(&cwd, init(), &Job::default()).unwrap();
    let url = "https://example.invalid/team/private.git";
    super::super::remotes::add(&root, "origin", url).unwrap();
    let connection = host
        .jobs
        .resolve(
            serde_json::from_value(json!({
                "url":url,"identity":{"method":"https","username":"alex","secret":"private_value"}
            }))
            .unwrap(),
        )
        .unwrap();
    connection.save(&root).unwrap();
    let mut git = super::super::network::command(&root, false, true);
    use_saved(&mut git, &root, "origin", true).unwrap();
    assert!(git
        .get_envs()
        .any(|(k, _)| k == "REMOTEAI_GIT_AUTHORIZATION"));
    assert!(git
        .get_args()
        .all(|s| !s.to_string_lossy().contains("private_value")));
    let config = fs::read_to_string(root.join(".git/config")).unwrap();
    assert!(!config.contains("private_value") && !config.contains("Authorization"));
    let snapshot = serde_json::to_string(&super::super::remotes::list(&root).unwrap()).unwrap();
    assert!(!snapshot.contains("private_value"));
    super::super::output(
        &root,
        &[
            "remote",
            "set-url",
            "--push",
            "origin",
            "https://other.invalid/x",
        ],
    )
    .unwrap();
    let mut other = super::super::network::command(&root, false, true);
    use_saved(&mut other, &root, "origin", true).unwrap();
    assert!(!other
        .get_envs()
        .any(|(k, _)| k == "REMOTEAI_GIT_AUTHORIZATION"));
    assert!(auth::forget(&cwd, "origin", "https://other.invalid/x").is_err());
    auth::forget(&cwd, "origin", url).unwrap();
    use_saved(&mut other, &root, "origin", false).unwrap();
    assert!(!other
        .get_envs()
        .any(|(k, _)| k == "REMOTEAI_GIT_AUTHORIZATION"));
}

#[test]
fn projects_use_a_non_replayable_start_and_expiring_job_handles() {
    let dir = tempfile::tempdir().unwrap();
    let cwd = execution_path(&dir.path().join("test project"));
    let host = host();
    let jobs = host.jobs.clone();
    let req: Request = serde_json::from_value(json!({
        "action":"startProject", "task":{"kind":"init","branch":"trunk"}
    }))
    .unwrap();
    let response = req
        .project(cwd, jobs.clone(), host.activity, host.guard)
        .unwrap();
    let Response::Project {
        reply: Reply::Started { job },
    } = response
    else {
        panic!()
    };
    assert!(jobs.status("wrong", true).is_err());
    let start = Instant::now();
    while matches!(jobs.status(&job, false).unwrap(), Reply::Running { .. }) {
        assert!(start.elapsed() < Duration::from_secs(20));
        std::thread::sleep(Duration::from_millis(30));
    }
    assert!(matches!(
        jobs.status(&job, false).unwrap(),
        Reply::Created { .. }
    ));
    let handle = jobs.active.lock().unwrap().get(&job).unwrap().clone();
    handle.updated.send_modify(|value| value.0 -= KEEP_RESULT);
    assert!(matches!(
        jobs.status(&job, false),
        Err(GitError::Sync("client.gitProject.expired"))
    ));
}

#[test]
fn cancelling_a_project_never_runs_the_pending_creation() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("cancelled");
    let host = host();
    let job = Arc::new(Job::default());
    host.jobs.register("pending", job.clone()).unwrap();
    host.jobs.status("pending", true).unwrap();
    let result = host.run(&execution_path(&target), init(), &job);
    assert!(matches!(
        result,
        Err(GitError::Sync("client.gitProject.cancelled"))
    ));
    assert!(!target.exists());
    let reply = serde_json::to_value(failed(GitError::Branch)).unwrap();
    assert_eq!(
        reply["message"],
        "client.errorsCodexGui.invalidBranchNameChooseAnotherName"
    );
}

#[tokio::test]
async fn subscriptions_deliver_progress_completion_and_late_snapshots_without_status_queries() {
    let jobs = ProjectJobs::default();
    let job = Arc::new(Job::default());
    jobs.register("one", job.clone()).unwrap();
    let mut frames = vec![];
    let watch = jobs.watch("one", |data| {
        frames.push(data.clone());
        match frames.len() {
            1 => job.progress(Phase::Starting, None, Some("device-code".into())),
            2 => job.set(Reply::Verified),
            _ => {}
        }
        true
    });
    tokio::time::timeout(Duration::from_secs(2), watch)
        .await
        .unwrap();
    assert_eq!(frames.len(), 3);
    assert_eq!(frames[0]["reply"]["phase"], "starting");
    assert_eq!(frames[1]["reply"]["code"], "device-code");
    assert_eq!(
        frames[2],
        json!({"kind":"project","reply":{"kind":"verified"}})
    );
    let mut replay = vec![];
    jobs.watch("one", |data| {
        replay.push(data.clone());
        true
    })
    .await;
    assert_eq!(replay, frames[2..]);
    assert_eq!(job.updated.receiver_count(), 0);
    job.updated.send_modify(|value| value.0 -= KEEP_RESULT);
    for id in ["one", "missing"] {
        let mut expired = vec![];
        jobs.watch(id, |data| {
            expired.push(data.clone());
            true
        })
        .await;
        assert_eq!(expired.len(), 1);
        assert_eq!(expired[0]["reply"]["message"], "client.gitProject.expired");
    }
}

#[tokio::test]
async fn dropping_a_viewer_stops_its_subscription_without_cancelling_the_job() {
    let jobs = ProjectJobs::default();
    let job = Arc::new(Job::default());
    jobs.register("one", job.clone()).unwrap();
    jobs.watch("one", |_| false).await;
    assert_eq!(job.updated.receiver_count(), 0);
    assert!(job.check().is_ok());
}

fn fixture_url(protocol: &str, port: &str) -> String {
    let value = std::env::var(port).unwrap().parse::<u16>().unwrap();
    format!("{protocol}://127.0.0.1:{value}")
}

fn invoke(host: &Host, cwd: &str, task: serde_json::Value) -> Result<Reply> {
    host.run(cwd, serde_json::from_value(task).unwrap(), &Job::default())
}

fn checkout_private(host: &Host, input: serde_json::Value) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("private checkout");
    let cwd = execution_path(&path);
    let task =
        json!({"kind":"clone", "connection":input,"recursive":true,"depth":1,"remember":true});
    let reply = invoke(host, &cwd, task).unwrap();
    assert!(matches!(
        reply,
        Reply::Created {
            save_failed: false,
            partial: false,
            ..
        }
    ));
    assert!(path.join("README.md").is_file());
    let config = fs::read_to_string(path.join(".git/config")).unwrap();
    assert!(!config.contains("fixture-password") && !config.contains("Authorization"));
    let root = path.canonicalize().unwrap();
    let fetch = &["fetch", "--no-recurse-submodules", "--", "origin"];
    let push = &[
        "push",
        "--no-force",
        "--",
        "origin",
        "HEAD:refs/heads/review",
    ];
    super::super::network::run(&root, fetch, GitError::Network).unwrap();
    super::super::network::run(&root, push, GitError::Push).unwrap();
    let url = input["url"].as_str().unwrap();
    super::super::output(&root, &["remote", "add", "mirror", url]).unwrap();
    super::super::output(
        &root,
        &[
            "remote",
            "add",
            "skipped",
            "https://127.0.0.1:1/private.git",
        ],
    )
    .unwrap();
    super::super::output(
        &root,
        &["config", "--local", "remote.skipped.skipFetchAll", "true"],
    )
    .unwrap();
    super::super::network::fetch_all(&root).unwrap();
    super::super::output(
        &root,
        &["rev-parse", "--verify", "refs/remotes/mirror/main"],
    )
    .unwrap();
    auth::forget(&cwd, "origin", input["url"].as_str().unwrap()).unwrap();
    assert!(super::super::network::run(&root, fetch, GitError::Network).is_err());
    if input["identity"]["method"] != "account" {
        let save = json!({"kind":"test","connection":input,"saveFor":"origin"});
        assert!(matches!(invoke(host, &cwd, save).unwrap(), Reply::Verified));
        super::super::network::run(&root, fetch, GitError::Network).unwrap();
        auth::forget(&cwd, "origin", url).unwrap();
    }
}

#[test]
#[ignore = "run with scripts/test-git-project.py, which provides the private HTTPS remote"]
fn fixture_empty_directory_login_and_publish() {
    use super::super::tests::{destination, info, perform};
    let dir = tempfile::tempdir().unwrap();
    let repo = super::super::super::tests::Repo(dir.path().canonicalize().unwrap().join("project"));
    fs::create_dir(&repo.0).unwrap();
    let cwd = execution_path(&repo.0);
    let host = host();
    let url = format!(
        "{}/private.git",
        fixture_url("https", "REMOTEAI_TEST_HTTPS_PORT")
    );
    let connection = json!({
        "url":url, "identity":{"method":"https","username":"alex","secret":"fixture-password"}
    });
    host.run(&cwd, init(), &Job::default()).unwrap();
    perform(
        &repo,
        json!({"action":"addRemote","name":"origin","url":url}),
    )
    .unwrap();
    repo.git(&["commit", "--allow-empty", "-m", "First commit"]);
    let publish = || {
        perform(
            &repo,
            json!({"action":"push","destination":destination(&repo, "fresh"),"setUpstream":true}),
        )
    };
    assert!(matches!(publish(), Err(GitError::Network)));
    let save = json!({"kind":"test","connection":connection,"saveFor":"origin"});
    assert!(matches!(
        invoke(&host, &cwd, save).unwrap(),
        Reply::Verified
    ));
    publish().unwrap();
    let state = info(&repo);
    assert_eq!(
        state["upstream"],
        json!({"remote":"origin","target":"fresh"})
    );
    perform(
        &repo,
        json!({"action":"fetch","remote":"origin","version":state["remotes"][0]["version"]}),
    )
    .unwrap();
    assert_eq!(state["head"], destination(&repo, "fresh")["expected"]);
    auth::forget(&cwd, "origin", &url).unwrap();
    assert!(matches!(publish(), Err(GitError::Network)));
}

#[test]
#[ignore = "run with scripts/test-git-project.py, which provides the isolated loopback servers"]
fn fixture_https_login_and_clone() {
    let server = fixture_url("https", "REMOTEAI_TEST_HTTPS_PORT");
    let url = format!("{server}/private.git");
    let host = host();
    let mut connection =
        json!({"url":url,"identity":{"method":"https","username":"alex","secret":"wrong"}});
    let test =
        |value: &serde_json::Value| invoke(&host, "", json!({"kind":"test","connection":value}));
    assert!(matches!(
        test(&connection),
        Err(GitError::Sync("client.gitProject.authFailed"))
    ));
    connection["identity"]["secret"] = json!("fixture-password");
    assert!(matches!(test(&connection).unwrap(), Reply::Verified));
    checkout_private(&host, connection);
    for provider in ["gitlab", "github"] {
        let reply = invoke(
            &host,
            "",
            json!({"kind":"login","server":server,"provider":provider,
            "token":"fixture-password"}),
        )
        .unwrap();
        assert!(!serde_json::to_string(&reply)
            .unwrap()
            .contains("fixture-password"));
        let Reply::Repositories { session, items, .. } = reply else {
            panic!()
        };
        assert_eq!(items.len(), 1);
        let account = json!({"method":"account","session":session});
        assert!(test(&json!({"url":format!("{server}/other.git"),"identity":account})).is_err());
        checkout_private(&host, json!({"url":url,"identity":account}));
        invoke(&host, "", json!({"kind":"logout","session":session})).unwrap();
        assert!(test(&json!({"url":url,"identity":account})).is_err());
    }
}

#[test]
#[ignore = "run with scripts/test-git-project.py, which provides an encrypted throwaway key"]
fn fixture_ssh_login_and_clone() {
    let dir = std::path::PathBuf::from(std::env::var_os("REMOTEAI_GIT_TEST_DIR").unwrap());
    let url = format!(
        "{}/private.git",
        fixture_url("ssh", "REMOTEAI_TEST_SSH_PORT")
    );
    let host = host();
    let mut connection = json!({"url":url,"identity":{"method":"ssh",
        "keyPath":dir.join("key with spaces"),"passphrase":"fixture-password"}});
    let test =
        |value: &serde_json::Value| invoke(&host, "", json!({"kind":"test","connection":value}));
    let Reply::Trust { fingerprint } = test(&connection).unwrap() else {
        panic!()
    };
    assert_eq!(
        fingerprint,
        std::env::var("REMOTEAI_TEST_FINGERPRINT").unwrap()
    );
    connection["fingerprint"] = json!(format!("SHA256:{}", "A".repeat(43)));
    assert!(matches!(
        test(&connection).unwrap(),
        Reply::Trust { fingerprint: actual } if actual == fingerprint
    ));
    connection["fingerprint"] = json!(fingerprint);
    assert!(matches!(test(&connection).unwrap(), Reply::Verified));
    let mut incorrect = connection.clone();
    incorrect["identity"]["passphrase"] = json!("incorrect fixture passphrase");
    assert!(matches!(
        test(&incorrect),
        Err(GitError::Sync("client.gitProject.authFailed"))
    ));
    checkout_private(&host, connection.clone());

    // Even a previous confirmation cannot override a change to an already known host.
    let known = dir.join("known_hosts");
    let previous = fs::read(dir.join("prior_hosts")).unwrap();
    fs::write(&known, &previous).unwrap();
    assert!(matches!(
        test(&connection),
        Err(GitError::Sync("client.gitProject.hostChanged"))
    ));
    assert_eq!(fs::read(known).unwrap(), previous);
}

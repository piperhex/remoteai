//! Opt-in measurement of the panel's real repository discovery and snapshot requests.
use super::{access, execute, tests::Repo, Access, GitState, Request, Response};
use std::{sync::Arc, time::Instant};

#[test]
#[ignore = "set REMOTEAI_GIT_BENCH_CWD to a local repository to measure Git panel reads"]
fn measure_workspace_snapshot() {
    let cwd = std::env::var("REMOTEAI_GIT_BENCH_CWD").expect("benchmark repository");
    for (sample, parallel) in (1..=3).flat_map(|sample| [(sample, false), (sample, true)]) {
        let state = GitState::default();
        let start = Instant::now();
        let Response::Repository(repository) = execute(Request::Repository {
            cwd: cwd.clone(),
            include_children: true,
        })
        .unwrap() else {
            panic!("repository response");
        };
        let roots: Vec<_> = repository
            .repositories
            .unwrap()
            .into_iter()
            .filter(|entry| entry.available)
            .map(|entry| entry.root)
            .collect();
        let discovery = start.elapsed();
        read_snapshot(&state, snapshot_requests(&roots, &cwd), parallel);
        eprintln!(
            "sample={sample} parallel={parallel} repositories={} discovery_ms={} total_ms={}",
            roots.len(),
            discovery.as_millis(),
            start.elapsed().as_millis()
        );
    }
}

fn snapshot_requests(roots: &[String], cwd: &str) -> Vec<Request> {
    roots
        .iter()
        .flat_map(|root| {
            [
                Request::Changes { cwd: root.clone() },
                Request::Repository {
                    cwd: root.clone(),
                    include_children: false,
                },
            ]
        })
        .chain([Request::History {
            cwd: cwd.to_owned(),
            skip: 0,
        }])
        .collect()
}

fn read_snapshot(
    state: &GitState,
    requests: Vec<Request>,
    parallel: bool,
) -> Vec<serde_json::Value> {
    std::thread::scope(|scope| {
        let workers: Vec<_> = requests
            .into_iter()
            .map(|request| {
                let guard = Arc::clone(&state.0);
                scope.spawn(move || {
                    let mode = if parallel {
                        request.access()
                    } else {
                        Access::Write
                    };
                    let cwd = request.cwd().map(str::to_owned);
                    let response =
                        access::with_guard(&guard, mode, cwd.as_deref(), |_| execute(request))
                            .unwrap();
                    serde_json::to_value(response).unwrap()
                })
            })
            .collect();
        workers
            .into_iter()
            .map(|worker| worker.join().unwrap())
            .collect()
    })
}

#[test]
fn parallel_repository_reads_preserve_contents_and_confirmation_versions() {
    let repo = Repo::new(true);
    repo.write("one.txt", "updated content\n");
    // Same content with changed stat data would normally invite an optional index refresh.
    repo.write("two.txt", "two\n");
    repo.write("untracked.txt", "untracked content\n");
    let cwd = repo.0.to_string_lossy().into_owned();
    let roots = vec![cwd.clone()];
    let requests = || {
        let mut requests = snapshot_requests(&roots, &cwd);
        requests.push(Request::Diff {
            cwd: cwd.clone(),
            path: "one.txt".to_owned(),
            commit: None,
            scope: None,
        });
        requests
    };
    let state = GitState::default();
    let before = read_snapshot(&state, requests(), false);
    super::super::status(&repo.0).unwrap();
    assert_eq!(read_snapshot(&state, requests(), true), before);
    assert_eq!(read_snapshot(&state, requests(), false), before);
}

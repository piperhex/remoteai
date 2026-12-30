use super::{command, read};
use crate::codex_gui::git::tool::{tests::Repo, timeline};
use serde_json::{json, to_value, Value};

fn commit(repo: &Repo, name: &str, hour: u8, author_hour: u8) {
    let date = |hour| format!("2025-10-01T{hour:02}:00:00+00:00");
    let result = command(&repo.0)
        .env("GIT_COMMITTER_DATE", date(hour))
        .env("GIT_AUTHOR_DATE", date(author_hour))
        .args(["commit", "--allow-empty", "-m", name])
        .output()
        .unwrap();
    assert!(result.status.success(), "{:?}", result.stderr);
}

#[test]
fn log_interleaves_tips_by_commit_time_without_stash_or_private_refs() {
    let repo = Repo::new(false);
    commit(&repo, "start", 1, 1);
    repo.git(&["switch", "-c", "feature/topic"]);
    commit(&repo, "topic", 3, 3);
    repo.git(&["switch", "-c", "scratch"]);
    commit(&repo, "backup", 6, 6);
    repo.git(&["update-ref", "refs/remoteai/history/backup", "HEAD"]);
    repo.git(&["switch", "main"]);
    repo.git(&["branch", "-D", "scratch"]);
    commit(&repo, "early", 2, 2);
    commit(&repo, "late", 4, 1);
    repo.git(&["update-ref", "refs/remotes/origin/main", "HEAD"]);
    repo.git(&["tag", "v1"]);
    repo.git(&["tag", "-a", "v2", "-m", "v2"]);
    repo.write("extra", "stash");
    repo.git(&["stash", "push", "-u"]);
    let page = to_value(read(&repo.0, 0).unwrap()).unwrap();
    let rows = page["commits"].as_array().unwrap();
    let subjects: Vec<_> = rows
        .iter()
        .map(|row| row["subject"].as_str().unwrap())
        .collect();
    assert_eq!(subjects, ["late", "topic", "early", "start"]);
    let first = &rows[0];
    assert_ne!(first["date"], first["commitDate"]);
    assert_eq!(first["isMine"], true);
    assert!(!page.to_string().contains("test@example.invalid"));
    let refs = first["decorations"].as_array().unwrap();
    assert!(refs.contains(&json!({"kind":"head","name":"main"})));
    assert!(refs.contains(&json!({"kind":"remote","name":"origin/main"})));
    assert!(refs.contains(&json!({"kind":"tag","name":"v1"})));
    assert!(refs.contains(&json!({"kind":"tag","name":"v2"})));
    assert_eq!(
        rows[1]["decorations"][0],
        json!({"kind":"local","name":"feature/topic"})
    );
    let offset = to_value(read(&repo.0, 2).unwrap()).unwrap();
    assert_eq!(offset["commits"][0], rows[2]);
    check_search(&repo, rows);
}

fn check_search(repo: &Repo, rows: &[Value]) {
    let request = json!({"action":"search","filters":{},"skip":0});
    let result = timeline::execute(&repo.0, serde_json::from_value(request).unwrap()).unwrap();
    let page = to_value(result).unwrap();
    let filtered = page["history"]["commits"].as_array().unwrap();
    assert_eq!(filtered.len(), rows.len());
    for (a, b) in filtered.iter().zip(rows) {
        assert_eq!(a["hash"], b["hash"]);
        assert_eq!(a["decorations"], b["decorations"]);
    }
    assert_eq!(filtered[1]["onCurrentBranch"], false);
    assert_eq!(filtered[2]["onCurrentBranch"], true);
}

#[test]
fn detached_head_and_configured_identity_are_not_branch_names() {
    let repo = Repo::new(true);
    repo.git(&["switch", "--detach"]);
    repo.git(&["commit", "--allow-empty", "-m", "detached"]);
    repo.git(&["config", "user.email", "another@example.invalid"]);
    let page = to_value(read(&repo.0, 0).unwrap()).unwrap();
    assert_eq!(page["commits"][0]["isMine"], false);
    assert_eq!(
        page["commits"][0]["decorations"],
        json!([{"kind":"head","name":"HEAD"}])
    );
}

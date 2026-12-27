use super::*;
use std::fs;

#[test]
fn writes_and_edits_the_selected_checkout_and_rejects_stale_writes() {
    let temp = tempfile::tempdir().unwrap();
    let project = temp.path().join("工作区");
    fs::create_dir(&project).unwrap();
    let cwd = project.to_str().unwrap();
    let saved = request(
        cwd,
        "project_write",
        json!({"path":"demo.txt","text":"before\r\n"}),
    )
    .unwrap();
    let list = request(cwd, "project_list", json!({})).unwrap();
    assert_eq!(list["entries"][0]["name"], "demo.txt");
    let file = request(cwd, "project_read", json!({"path":"demo.txt"})).unwrap();
    assert_eq!(file["text"], "before\r\n");
    assert_eq!(file["revision"], saved["revision"]);
    let edit =
        json!({"path":"demo.txt","text":"after","oldText":"before","revision":saved["revision"]});
    request(cwd, "project_edit", edit.clone()).unwrap();
    assert!(request(cwd, "project_edit", edit).is_err());
    assert!(request(
        cwd,
        "project_write",
        json!({"path":"demo.txt","text":"stale"})
    )
    .is_err());
    assert!(request(
        cwd,
        "project_write",
        json!({"path":"demo.txt","text":"stale","revision":saved["revision"]})
    )
    .is_err());
    assert_eq!(
        fs::read_to_string(project.join("demo.txt")).unwrap(),
        "after\r\n"
    );
}

#[test]
fn file_calls_cannot_change_root_or_escape_by_path_or_symlink() {
    let temp = tempfile::tempdir().unwrap();
    let project = temp.path().join("root");
    let outside = temp.path().join("outside");
    fs::create_dir(&project).unwrap();
    fs::create_dir(&outside).unwrap();
    fs::write(outside.join("private.txt"), "private").unwrap();
    let cwd = project.to_str().unwrap();
    for path in [outside.join("private.txt"), "../outside/private.txt".into()] {
        assert!(request(cwd, "project_read", json!({"path":path})).is_err());
        assert!(request(cwd, "project_write", json!({"path":path,"text":"no"})).is_err());
    }
    assert!(request(cwd, "project_list", json!({"path":outside})).is_err());
    assert!(request(
        cwd,
        "project_read",
        json!({"path":"private.txt","cwd":outside})
    )
    .is_err());
    #[cfg(unix)]
    std::os::unix::fs::symlink(&outside, project.join("link")).unwrap();
    #[cfg(windows)]
    if std::os::windows::fs::symlink_dir(&outside, project.join("link")).is_err() {
        return;
    }
    assert!(request(cwd, "project_write", json!({"path":"link/new","text":"no"})).is_err());
    assert!(request(cwd, "project_read", json!({"path":"link/private.txt"})).is_err());
    assert!(!outside.join("new").exists());
}

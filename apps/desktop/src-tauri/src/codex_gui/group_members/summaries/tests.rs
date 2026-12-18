use super::*;
use rusqlite::Connection;

fn fixture() -> tempfile::TempDir {
    let home = tempfile::tempdir().unwrap();
    let connection = Connection::open(home.path().join("state_5.sqlite")).unwrap();
    connection
        .execute_batch(
            "CREATE TABLE threads (id TEXT PRIMARY KEY, history_mode TEXT, name TEXT,
        title TEXT, preview TEXT, cwd TEXT, updated_at INTEGER, archived INTEGER, source TEXT);
        WITH RECURSIVE sequence(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM sequence WHERE n<10000)
        INSERT INTO threads SELECT 'thread-'||n, 'paginated', 'Conversation '||n, 'Question',
        'Question', '/project', n, n=2, 'cli' FROM sequence;
        UPDATE threads SET source='exec' WHERE id='thread-3';
        UPDATE threads SET preview='', title='' WHERE id='thread-4';",
        )
        .unwrap();
    home
}

#[test]
fn reads_only_explicit_members_including_old_chats_without_loading_history() {
    let home = fixture();
    let mut query = Query {
        thread_ids: [
            "thread-1", "thread-2", "thread-3", "thread-4", "thread-1", "missing",
        ]
        .map(str::to_owned)
        .to_vec(),
        archived: false,
    };
    let recent = read(home.path(), Path::new("/scratch"), &query).unwrap();
    assert_eq!(recent.len(), 1);
    assert_eq!(recent[0].id, "thread-1");
    assert_eq!(recent[0].name, "Conversation 1");
    assert_eq!(recent[0].cwd, "/project");
    assert_eq!(recent[0].updated_at, 1);
    query.archived = true;
    let archived = read(home.path(), Path::new("/scratch"), &query).unwrap();
    assert_eq!(archived.len(), 1);
    assert_eq!(archived[0].id, "thread-2");
    assert!(!home.path().join("sessions").exists());
}

#[test]
fn validates_ids_and_binds_them_as_data() {
    for id in [String::new(), "x".repeat(201), "bad\0id".to_owned()] {
        assert!(Query {
            thread_ids: vec![id],
            archived: false
        }
        .validate()
        .is_err());
    }
    let home = fixture();
    let query = Query {
        thread_ids: vec!["' OR 1=1 --".into()],
        archived: false,
    };
    assert!(read(home.path(), Path::new("/scratch"), &query)
        .unwrap()
        .is_empty());
}

#[test]
fn modern_previews_skip_legacy_names_and_mixed_pages_keep_manual_names() {
    let home = fixture();
    let index = home.path().join("session_index.jsonl");
    std::fs::create_dir(&index).unwrap();
    let query = Query {
        thread_ids: vec!["thread-1".into(), "thread-5".into()],
        archived: false,
    };
    let page = read(home.path(), Path::new("/scratch"), &query).unwrap();
    assert_eq!(page[0].name, "Conversation 5");
    std::fs::remove_dir(&index).unwrap();
    std::fs::write(
        index,
        r#"{"id":"thread-5","thread_name":"Older title"}
{"id":"thread-6","thread_name":"Other title"}
{"id":"thread-5","thread_name":"Manual title"}"#,
    )
    .unwrap();
    let connection = Connection::open(home.path().join("state_5.sqlite")).unwrap();
    connection
        .execute_batch("UPDATE threads SET history_mode = NULL, title = NULL WHERE id = 'thread-5'")
        .unwrap();
    let page = read(home.path(), Path::new("/scratch"), &query).unwrap();
    assert_eq!(page[0].name, "Manual title");
    assert_eq!(page[1].name, "Conversation 1");
}

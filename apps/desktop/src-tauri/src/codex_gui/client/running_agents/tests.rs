use super::*;
use rusqlite::{params, Connection};
use serde_json::json;
use tempfile::TempDir;

struct Fixture {
    home: TempDir,
    history: Connection,
    cache: Cache,
}

impl Fixture {
    fn new() -> Self {
        let home = tempfile::tempdir().unwrap();
        let db = Connection::open(home.path().join("state_5.sqlite")).unwrap();
        db.execute_batch(
            "CREATE TABLE threads (id TEXT PRIMARY KEY, archived INTEGER DEFAULT 0,
                created_at INTEGER DEFAULT 1, agent_path TEXT, agent_nickname TEXT,
                model TEXT, reasoning_effort TEXT, tokens_used INTEGER);
             CREATE TABLE thread_spawn_edges (parent_thread_id TEXT,child_thread_id TEXT);
             INSERT INTO threads(id,agent_path,agent_nickname,model,reasoning_effort,tokens_used)
                VALUES ('a','/root/frontend','Ada','gpt-6','high',18200),
                       ('b','/root/backend',NULL,'gpt-6','medium',0),
                       ('nested','/root/frontend/test',NULL,NULL,NULL,NULL),
                       ('other','/root/private',NULL,NULL,NULL,NULL);
             INSERT INTO thread_spawn_edges VALUES ('parent','a'),('parent','b'),('a','nested'),('foreign','other');",
        ).unwrap();
        let history = Connection::open(home.path().join("thread_history_1.sqlite")).unwrap();
        history.execute_batch(
            "CREATE TABLE thread_turns(thread_id TEXT,turn_id TEXT,root_turn_id TEXT,
                rollout_ordinal INTEGER,status TEXT,started_at INTEGER,completed_at INTEGER,duration_ms INTEGER);
             CREATE TABLE thread_items(thread_id TEXT,turn_id TEXT,rollout_ordinal INTEGER,
                updated_at_ordinal INTEGER,item_type TEXT,item_json TEXT,completed_at_ms INTEGER);
             INSERT INTO thread_turns VALUES
                ('a','old','previous',0,'completed',0,120,120000),
                ('a','first','current',1,'completed',130,132,2000),
                ('a','next','current',2,'completed',140,143,3000),
                ('b','unrelated','previous',1,'completed',10,80,70000),
                ('nested','nested-turn','current',1,'inProgress',unixepoch()-5,NULL,NULL),
                ('other','foreign','current',1,'failed',50,60,NULL);",
        ).unwrap();
        Self {
            home,
            history,
            cache: Cache::default(),
        }
    }

    fn item(&self, turn: &str, ordinal: u64, value: Value) {
        self.history
            .execute(
                "INSERT INTO thread_items VALUES ('a',?1,?2,?2,?3,?4,100)",
                params![turn, ordinal, value["type"].as_str(), value.to_string()],
            )
            .unwrap();
    }

    fn read(&mut self) -> Vec<Agent> {
        let roots = Roots::from([("parent".into(), "current".into())]);
        history::snapshot(self.home.path(), &roots, Vec::new(), &mut self.cache).unwrap()
    }
}

#[test]
fn isolates_the_active_tree_and_counts_reused_children_once() {
    let mut data = Fixture::new();
    data.item(
        "old",
        1,
        json!({"type":"agentMessage","text":"old message"}),
    );
    data.item(
        "first",
        2,
        json!({"type":"commandExecution","aggregatedOutput":"private output"}),
    );
    data.item(
        "first",
        3,
        json!({"type":"agentMessage","text":"First update"}),
    );
    data.item(
        "next",
        4,
        json!({"type":"reasoning","content":"private reasoning"}),
    );
    data.item(
        "next",
        5,
        json!({"type":"mcpToolCall","arguments":"private input"}),
    );
    data.item(
        "next",
        6,
        json!({"type":"agentMessage","text":"  Latest update  "}),
    );
    let agents = data.read();
    assert_eq!(agents.len(), 2);
    let primary = &agents[0];
    assert_eq!(primary.id, "a");
    assert_eq!(primary.status, Status::Completed);
    assert_eq!(primary.elapsed_ms, Some(5000));
    assert_eq!(primary.total_tokens, Some(18200));
    let activity = primary.activity.as_ref().unwrap();
    assert_eq!(activity.message.as_deref(), Some("Latest update"));
    assert_eq!(activity.tool_count, 2);
    assert!(activity.active_tool.is_none());
    assert_eq!(agents[1].id, "nested");
    assert_eq!(agents[1].parent_id, "parent");
    assert_eq!(agents[1].status, Status::Running);
    assert!(agents[1].elapsed_ms.unwrap() >= 5000);
    let wire = serde_json::to_string(&agents).unwrap();
    assert!(!wire.contains("private"));
    assert!(!wire.contains("old message"));
}

#[test]
fn reads_only_changed_items_and_deduplicates_successfully_edited_paths() {
    let mut data = Fixture::new();
    data.item(
        "first",
        1,
        json!({"type":"fileChange","status":"completed",
        "changes":[{"path":"C:\\secret\\style.css","diff":"sensitive"},{"path":"/secret/app.ts"}]}),
    );
    data.item(
        "next",
        2,
        json!({"type":"fileChange","status":"completed",
        "changes":[{"path":"/secret/app.ts"},{"path":"/other/app.ts"}]}),
    );
    data.item(
        "next",
        3,
        json!({"type":"fileChange","status":"failed","changes":[{"path":"failed.ts"}]}),
    );
    let first = data.read();
    let activity = first[0].activity.as_ref().unwrap();
    assert_eq!(activity.file_count, 3);
    assert_eq!(activity.files, ["style.css", "app.ts", "app.ts"]);
    assert!(!serde_json::to_string(&first).unwrap().contains("secret"));
    assert_eq!(data.read()[0].activity.as_ref().unwrap().tool_count, 3);
    data.item(
        "next",
        4,
        json!({"type":"agentMessage","text":"文".repeat(800)}),
    );
    let updated = data.read();
    let message = updated[0]
        .activity
        .as_ref()
        .unwrap()
        .message
        .as_ref()
        .unwrap();
    assert_eq!(message.chars().count(), MAX_SUMMARY_CHARS + 1);
    assert!(message.ends_with('…'));
    data.history
        .execute_batch("UPDATE thread_turns SET status='failed' WHERE turn_id='next'")
        .unwrap();
    assert_eq!(data.read()[0].status, Status::Failed);
}

#[test]
fn a_completed_tool_no_longer_looks_active_and_a_cycle_cannot_duplicate_a_child() {
    let mut data = Fixture::new();
    let db = Connection::open(data.home.path().join("state_5.sqlite")).unwrap();
    db.execute_batch("INSERT INTO thread_spawn_edges VALUES ('nested','a')")
        .unwrap();
    data.history.execute_batch(
        "INSERT INTO thread_items VALUES ('nested','nested-turn',3,3,'commandExecution','{}',NULL)"
    ).unwrap();
    let agents = data.read();
    assert_eq!(agents.len(), 2);
    assert_eq!(
        agents[1].activity.as_ref().unwrap().active_tool.as_deref(),
        Some("commandExecution")
    );
    data.history
        .execute_batch("UPDATE thread_items SET completed_at_ms=100, updated_at_ordinal=4")
        .unwrap();
    let agents = data.read();
    let activity = agents[1].activity.as_ref().unwrap();
    assert!(activity.active_tool.is_none());
    assert_eq!(activity.tool_count, 1);
}

#[test]
fn lifecycle_hints_bridge_persistence_and_approvals_are_scoped_to_the_agent() {
    let mut data = Fixture::new();
    let items = json!([
        {"type":"subAgentActivity","agentThreadId":"a","kind":"started"},
        {"type":"subAgentActivity","agentThreadId":"new","kind":"started","agentPath":"/root/new",
         "model":"gpt-6","reasoningEffort":"high"},
        {"type":"subAgentActivity","agentThreadId":"new","kind":"started"},
        {"type":"subAgentActivity","agentThreadId":"parent","kind":"started"},
        {"type":"subAgentActivity","agentThreadId":"../unknown","kind":"started"}
    ]);
    let roots = Roots::from([("parent".into(), "current".into())]);
    let hints = hints("parent", "current", &items);
    let mut agents = history::snapshot(data.home.path(), &roots, hints, &mut data.cache).unwrap();
    assert_eq!(agents.len(), 3);
    assert_eq!(agents[2].status, Status::PendingInit);
    assert_eq!(agents[2].reasoning_effort.as_deref(), Some("high"));
    assert!(agents[2].activity.is_none());
    let requests = [
        protocol::GuiEvent {
            id: Some(json!(1)),
            method: "item/tool/requestUserInput".into(),
            params: json!({"threadId":"new"}),
        },
        protocol::GuiEvent {
            id: Some(json!(2)),
            method: "item/fileChange/requestApproval".into(),
            params: json!({"threadId":"nested"}),
        },
        protocol::GuiEvent {
            id: Some(json!(3)),
            method: "item/fileChange/requestApproval".into(),
            params: json!({"threadId":"a"}),
        },
    ];
    apply_waits(&mut agents, requests.iter());
    assert_eq!(agents[0].status, Status::Completed);
    assert_eq!(agents[1].status, Status::WaitingOnApproval);
    assert_eq!(agents[2].status, Status::WaitingOnUserInput);
    let empty =
        history::snapshot(data.home.path(), &Roots::new(), Vec::new(), &mut data.cache).unwrap();
    assert!(empty.is_empty());
}

#[test]
fn running_agents_are_a_bounded_gui_read_and_never_a_raw_cli_method() {
    let request = serde_json::from_value::<protocol::GuiRequest>(json!({
        "operation":"runningAgents","threadIds":["parent"]
    }))
    .unwrap();
    assert!(request.into_rpc().is_err());
    assert!(validate(&["parent".into()]).is_ok());
    assert!(validate(&["../parent".into()]).is_err());
    assert!(validate(&vec!["parent".to_string(); MAX_PARENTS + 1]).is_err());
}

//! The CLI stores paginated turns separately from its indexed spawn relationships.
//! Restrict every read to the connected client's home and the current root turn.
use super::{Activity, Agent, Roots, Status, MAX_FILE_NAMES, MAX_SUMMARY_CHARS};
use crate::{conversation_hub, local_proxy::session_metrics};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, Result};
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    time::Duration,
};

const BUSY_TIMEOUT: Duration = Duration::from_millis(75);
const MAX_DEPTH: usize = 16;
const MAX_AGENTS: usize = 128;

#[derive(Default)]
pub(crate) struct Cache {
    entries: HashMap<String, Cached>,
}

struct Cached {
    turn: String,
    revision: i64,
    activity: Activity,
}

fn open(path: PathBuf) -> Result<Connection> {
    let connection = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    connection.busy_timeout(BUSY_TIMEOUT)?;
    Ok(connection)
}

pub(super) fn snapshot(
    home: &Path,
    roots: &Roots,
    mut hints: Vec<Agent>,
    cache: &mut Cache,
) -> Result<Vec<Agent>> {
    if roots.is_empty() {
        cache.entries.clear();
        return Ok(Vec::new());
    }
    hints.truncate(MAX_AGENTS);
    let (Some(state), Some(history)) = (
        conversation_hub::latest_state_db(home),
        conversation_hub::latest_versioned_db(home, "thread_history_"),
    ) else {
        cache.entries.clear();
        return Ok(hints);
    };
    let mut state = open(state)?;
    let mut history = open(history)?;
    let mut agents = {
        let meta = state.transaction()?;
        let timeline = history.transaction()?;
        let mut reader = Reader {
            state: &meta,
            history: &timeline,
            cache,
            now: chrono::Utc::now().timestamp_millis(),
        };
        reader.read(roots)?
    };
    let ids = agents
        .iter()
        .map(|agent| agent.id.as_str())
        .collect::<HashSet<_>>();
    cache.entries.retain(|id, _| ids.contains(id.as_str()));
    hints.retain(|hint| !ids.contains(hint.id.as_str()));
    agents.extend(hints);
    agents.truncate(MAX_AGENTS);
    // Do not hold SQLite snapshots while acquiring a proxy registry lock.
    for agent in &mut agents {
        agent.metrics = session_metrics::load_session_metrics(&agent.id).ok();
    }
    Ok(agents)
}

struct Reader<'a> {
    state: &'a Connection,
    history: &'a Connection,
    cache: &'a mut Cache,
    now: i64,
}

impl Reader<'_> {
    fn read(&mut self, roots: &Roots) -> Result<Vec<Agent>> {
        let mut result = Vec::new();
        for (parent, turn) in roots {
            let mut seen = HashSet::from([parent.clone()]);
            let mut pending = vec![(parent.clone(), 0)];
            while let Some((id, depth)) = pending.pop() {
                if depth == MAX_DEPTH {
                    continue;
                }
                let mut children = self.children(&id, parent, turn)?;
                children.retain(|child| seen.insert(child.id.clone()));
                pending.extend(children.iter().map(|child| (child.id.clone(), depth + 1)));
                result.extend(children);
                if result.len() >= MAX_AGENTS {
                    return Ok(result);
                }
            }
        }
        Ok(result)
    }

    fn children(&mut self, id: &str, parent: &str, turn: &str) -> Result<Vec<Agent>> {
        let mut query = self.state.prepare_cached(
            "SELECT t.id, t.agent_path, t.agent_nickname, t.model, t.reasoning_effort, t.tokens_used
             FROM thread_spawn_edges e JOIN threads t ON t.id = e.child_thread_id
             WHERE e.parent_thread_id = ?1 AND t.archived = 0
             ORDER BY t.created_at, t.id",
        )?;
        let mut rows = query.query([id])?;
        let mut agents = Vec::new();
        while let Some(row) = rows.next()? {
            let child: String = row.get(0)?;
            let Some(timing) = self.timing(&child, turn)? else {
                continue;
            };
            let activity = self.activity(&child, turn)?;
            agents.push(Agent {
                id: child,
                parent_id: parent.to_string(),
                root_turn_id: turn.to_string(),
                path: row.get(1)?,
                nickname: row.get(2)?,
                model: row.get(3)?,
                reasoning_effort: row.get(4)?,
                total_tokens: row.get(5)?,
                status: timing.status,
                elapsed_ms: timing.elapsed_ms,
                activity: Some(activity),
                metrics: None,
            });
            if agents.len() >= MAX_AGENTS {
                break;
            }
        }
        Ok(agents)
    }

    fn timing(&self, id: &str, turn: &str) -> Result<Option<Timing>> {
        let mut query = self.history.prepare_cached(
            "SELECT status, started_at, completed_at, duration_ms FROM thread_turns
             WHERE thread_id = ?1 AND root_turn_id = ?2 ORDER BY rollout_ordinal",
        )?;
        let mut rows = query.query([id, turn])?;
        let mut latest = None;
        let mut elapsed_ms = None;
        while let Some(row) = rows.next()? {
            let status = Status::from_turn(&row.get::<_, String>(0)?);
            let duration = row.get::<_, Option<u64>>(3)?.or(elapsed(
                row.get(1)?,
                row.get(2)?,
                status,
                self.now,
            ));
            if let Some(ms) = duration {
                elapsed_ms = Some(elapsed_ms.unwrap_or(0_u64).saturating_add(ms));
            }
            latest = Some(Timing { status, elapsed_ms });
        }
        Ok(latest)
    }

    fn activity(&mut self, id: &str, turn: &str) -> Result<Activity> {
        // The per-thread update index covers both newly inserted items and later completions.
        let revision = self
            .history
            .prepare_cached(
                "SELECT updated_at_ordinal FROM thread_items WHERE thread_id=?1
             ORDER BY updated_at_ordinal DESC LIMIT 1",
            )?
            .query_row([id], |row| row.get(0))
            .optional()?
            .unwrap_or(-1);
        if let Some(entry) = self.cache.entries.get(id) {
            if entry.turn == turn && entry.revision == revision {
                return Ok(entry.activity.clone());
            }
        }
        let activity = activity(self.history, id, turn)?;
        self.cache.entries.insert(
            id.to_string(),
            Cached {
                turn: turn.to_string(),
                revision,
                activity: activity.clone(),
            },
        );
        Ok(activity)
    }
}

struct Timing {
    status: Status,
    elapsed_ms: Option<u64>,
}

fn elapsed(start: Option<i64>, end: Option<i64>, status: Status, now: i64) -> Option<u64> {
    let end = if status == Status::Running {
        now
    } else {
        end?.saturating_mul(1000)
    };
    Some(end.saturating_sub(start?.saturating_mul(1000)).max(0) as u64)
}

fn activity(history: &Connection, id: &str, turn: &str) -> Result<Activity> {
    // Project only public updates and successful edit paths. Tool arguments, diffs, command
    // output, image bodies and reasoning are never returned by this query.
    let mut query = history.prepare_cached(
        "SELECT i.item_type,
           CASE WHEN i.item_type='agentMessage' AND json_valid(i.item_json)
                THEN substr(json_extract(i.item_json, '$.text'), 1, ?3) END,
           CASE WHEN i.item_type='fileChange' AND json_valid(i.item_json)
                AND json_extract(i.item_json, '$.status')='completed'
                THEN (SELECT json_group_array(json_extract(value, '$.path'))
                      FROM json_each(i.item_json, '$.changes')) END,
           i.completed_at_ms IS NULL
         FROM thread_turns t CROSS JOIN thread_items i ON i.thread_id=t.thread_id AND i.turn_id=t.turn_id
         WHERE t.thread_id=?1 AND t.root_turn_id=?2 AND i.item_type IN
           ('agentMessage','commandExecution','fileChange','mcpToolCall','dynamicToolCall',
            'webSearch','imageGeneration','imageView','collabAgentToolCall')
         ORDER BY t.rollout_ordinal, i.rollout_ordinal",
    )?;
    let mut rows = query.query(params![id, turn, MAX_SUMMARY_CHARS + 1])?;
    let mut activity = Activity::default();
    let mut paths = HashSet::new();
    while let Some(row) = rows.next()? {
        let kind: String = row.get(0)?;
        if kind == "agentMessage" {
            if let Some(text) = row
                .get::<_, Option<String>>(1)?
                .filter(|s| !s.trim().is_empty())
            {
                activity.message = Some(excerpt(text.trim(), MAX_SUMMARY_CHARS));
            }
            continue;
        }
        activity.tool_count += 1;
        if row.get::<_, bool>(3)? {
            activity.active_tool = Some(kind);
        }
        if let Some(changes) = row.get::<_, Option<String>>(2)? {
            collect_files(&mut activity, &mut paths, &changes);
        }
    }
    activity.file_count = paths.len();
    Ok(activity)
}

fn collect_files(activity: &mut Activity, paths: &mut HashSet<String>, changes: &str) {
    let Ok(changes) = serde_json::from_str::<Vec<Option<String>>>(changes) else {
        return;
    };
    for path in changes.into_iter().flatten() {
        if path.is_empty() || !paths.insert(path.clone()) || activity.files.len() == MAX_FILE_NAMES
        {
            continue;
        }
        if let Some(name) = path.rsplit(['/', '\\']).next() {
            activity.files.push(excerpt(name, 90));
        }
    }
}

fn excerpt(value: &str, limit: usize) -> String {
    match value.char_indices().nth(limit) {
        Some((end, _)) => format!("{}…", &value[..end]),
        None => value.to_owned(),
    }
}

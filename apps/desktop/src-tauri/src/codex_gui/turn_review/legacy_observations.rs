//! Old journal rows (including already cached pages) contain workspace-wide diffs.
//! Use the optional local timeline to detect overlaps without rewriting saved evidence.
use crate::codex_gui::{platform::comparable_path, worktree_observation::Overlap};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, Result};
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    time::Duration,
};

pub(super) fn filter(home: &Path, db: &Connection, thread: &str, turns: &mut [Value]) {
    let legacy: Vec<_> = turns.iter_mut().filter_map(legacy_turn).collect();
    if legacy.is_empty() {
        return;
    }
    let Some(path) = crate::conversation_hub::latest_versioned_db(home, "thread_history_") else {
        return;
    };
    // Older engines may lack timing columns. A missing or busy timeline must not
    // turn a readable review into an error or stall the journal worker.
    let _ = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .and_then(|history| filter_page(&history, db, thread, legacy));
}

fn legacy_turn(turn: &mut Value) -> Option<&mut Value> {
    let observation = turn.get_mut("workspaceObservation")?.as_object_mut()?;
    if observation.remove("scopeChecked").is_some()
        || observation.get("paths")?.as_array()?.is_empty()
    {
        return None;
    }
    Some(turn)
}

struct Window<'a> {
    start: i64,
    end: i64,
    root: PathBuf,
    turn: &'a mut Value,
    overlap: Overlap,
}

fn filter_page(
    history: &Connection,
    db: &Connection,
    thread: &str,
    turns: Vec<&mut Value>,
) -> Result<()> {
    history.busy_timeout(Duration::ZERO)?;
    let mut timing = history.prepare(
        "SELECT started_at,completed_at FROM thread_turns
         WHERE thread_id=?1 AND turn_id=?2 AND completed_at>started_at",
    )?;
    let mut windows = Vec::new();
    for turn in turns {
        let Some(cwd) = turn["reviewCwd"].as_str().filter(|cwd| !cwd.is_empty()) else {
            continue;
        };
        let key = params![thread, turn["id"].as_str()];
        if let Some((start, end)) = timing
            .query_row(key, |row| Ok((row.get(0)?, row.get(1)?)))
            .optional()?
        {
            windows.push(Window {
                start,
                end,
                root: comparable_path(cwd).into(),
                turn,
                overlap: Overlap::default(),
            });
        }
    }
    if windows.is_empty() {
        return Ok(());
    }
    find_peers(history, db, thread, &mut windows)?;
    for window in windows {
        prune(&mut window.turn["workspaceObservation"], &window.overlap);
    }
    Ok(())
}

fn find_peers(
    history: &Connection,
    db: &Connection,
    thread: &str,
    windows: &mut [Window],
) -> Result<()> {
    // The timeline is indexed by thread and turn, not by time. Share one range
    // scan across the requested page and look up only overlapping review keys.
    let start = windows.iter().map(|window| window.start).min();
    let end = windows.iter().map(|window| window.end).max();
    let mut peers = history.prepare(
        "SELECT thread_id,turn_id,started_at,completed_at FROM thread_turns
         WHERE thread_id<>?1 AND completed_at>?2 AND started_at<?3 AND completed_at>started_at",
    )?;
    let mut directory =
        db.prepare("SELECT cwd FROM turns WHERE thread=?1 AND turn=?2 AND cwd<>''")?;
    let mut peers = peers.query(params![thread, start, end])?;
    while let Some(row) = peers.next()? {
        let (start, end) = (row.get::<_, i64>(2)?, row.get::<_, i64>(3)?);
        let key = [row.get::<_, String>(0)?, row.get::<_, String>(1)?];
        let Some(cwd) = directory
            .query_row(key, |row| row.get::<_, String>(0))
            .optional()?
        else {
            continue;
        };
        let peer = comparable_path(&cwd);
        for window in windows
            .iter_mut()
            .filter(|w| w.start < end && start < w.end)
        {
            window.overlap.include(&window.root, Path::new(&peer));
        }
    }
    Ok(())
}

fn prune(observation: &mut Value, overlap: &Overlap) {
    let Some(paths) = observation["paths"].as_array_mut() else {
        return;
    };
    let count = paths.len();
    paths.retain(|path| !path.as_str().is_some_and(|path| overlap.contains(path)));
    if paths.len() != count {
        observation["complete"] = json!(false);
    }
    if let Some(previews) = observation
        .get_mut("previews")
        .and_then(Value::as_array_mut)
    {
        previews.retain(|file| {
            !file["path"]
                .as_str()
                .is_some_and(|path| overlap.contains(path))
        });
    }
}

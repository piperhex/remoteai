use super::*;

pub(super) fn edges(
    source: &Path,
    all: &[RolloutSnapshot],
) -> Result<Vec<(String, String)>, String> {
    let mut edges = all
        .iter()
        .flat_map(|item| {
            [&item.history_base_thread_id, &item.parent_thread_id]
                .into_iter()
                .flatten()
                .map(|parent| (parent.clone(), item.session_id.clone()))
        })
        .collect::<Vec<_>>();
    let Some(path) = latest_state_db(source) else {
        return Ok(edges);
    };
    let connection = Connection::open(path).map_err(|error| error.to_string())?;
    // Attached chats depend on their source even when the rollout contains no spawn edge.
    let has_attachments: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('threads') WHERE name='attached_thread_parent_id')",
        [], |row| row.get(0),
    ).map_err(|error| error.to_string())?;
    if has_attachments {
        let mut attached = connection.prepare(
            "SELECT attached_thread_parent_id, id FROM threads WHERE attached_thread_parent_id IS NOT NULL",
        ).map_err(|error| error.to_string())?;
        let rows = attached
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(|error| error.to_string())?;
        edges.extend(
            rows.collect::<Result<Vec<(String, String)>, _>>()
                .map_err(|error| error.to_string())?,
        );
    }
    if !table_exists(&connection, "thread_spawn_edges")? {
        return Ok(edges);
    }
    let mut statement = connection
        .prepare("SELECT parent_thread_id, child_thread_id FROM thread_spawn_edges")
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|error| error.to_string())?;
    edges.extend(
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?,
    );
    Ok(edges)
}

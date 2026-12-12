//! Lossless writes for synchronization. The source can be removed after a successful batch.
use super::*;

pub(super) fn is_projection(snapshot: &SqliteTableSnapshot) -> bool {
    snapshot.database.starts_with(CATALOG_PREFIX)
        && matches!(
            snapshot.table.as_str(),
            "local_thread_catalog" | "local_thread_catalog_scan_entries"
        )
}

pub(super) fn optional_database(snapshot: &SqliteTableSnapshot) -> bool {
    (snapshot.database == "logs" && snapshot.table == "logs") || is_projection(snapshot)
}

pub(super) fn requires_exact_rows(snapshot: &SqliteTableSnapshot) -> bool {
    snapshot.database == "thread_history" || snapshot.database.starts_with(CATALOG_PREFIX)
}

fn local_host(connection: &Connection) -> Result<String, String> {
    // A source host ID can name a remote copy on the target. Never guess between local hosts.
    let mut statement = connection
        .prepare("SELECT host_id FROM local_thread_catalog_hosts WHERE host_kind = 'local' LIMIT 2")
        .map_err(|error| error.to_string())?;
    let hosts = statement
        .query_map([], |row| row.get::<_, SqlValue>(0))
        .map_err(|error| error.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| error.to_string())?;
    match hosts.as_slice() {
        [SqlValue::Text(id)] if !id.is_empty() => Ok(id.clone()),
        _ => Err("Incompatible catalog schema: expected one local host".into()),
    }
}

fn insert_sql(table: &str, columns: &[String]) -> String {
    let names = columns
        .iter()
        .map(|name| quote_identifier(name))
        .collect::<Vec<_>>()
        .join(", ");
    let values = vec!["?"; columns.len()].join(", ");
    // Never replace an unrelated row on a narrower unique key, or let a column default
    // silently replace an explicit NULL. RETURNING also detects lossy type conversions.
    format!(
        "INSERT OR ABORT INTO {} ({names}) VALUES ({values}) RETURNING {names}",
        quote_identifier(table)
    )
}

pub(super) fn restore(
    connection: &mut Connection,
    snapshot: &SqliteTableSnapshot,
    session_id: &str,
) -> Result<(), String> {
    let Some(first) = snapshot.rows.first() else {
        return Ok(());
    };
    let transaction = connection
        .transaction()
        .map_err(|error| error.to_string())?;
    let mut host = None;
    if snapshot.database.starts_with(CATALOG_PREFIX)
        && table_has_column(&transaction, &snapshot.table, "host_id")?
    {
        let index = first
            .columns
            .iter()
            .position(|name| name == "host_id")
            .ok_or_else(|| "Incompatible catalog schema: missing host_id".to_string())?;
        host = Some((index, local_host(&transaction)?));
    }
    let sql = insert_sql(&snapshot.table, &first.columns);
    let mut insert = transaction
        .prepare(&sql)
        .map_err(|error| error.to_string())?;
    for row in &snapshot.rows {
        if row.columns != first.columns
            || row.columns.len() != row.values.len()
            || sqlite_row_text(row, "thread_id") != Some(session_id)
        {
            return Err(format!("Invalid row schema in {}", snapshot.table));
        }
        let mut values = row.values.iter().map(sql_value).collect::<Vec<_>>();
        if let Some((index, id)) = &host {
            values[*index] = SqlValue::Text(id.clone());
        }
        verify_insert(&mut insert, &values, &snapshot.table)?;
    }
    drop(insert);
    transaction.commit().map_err(|error| error.to_string())
}

fn verify_insert(
    insert: &mut rusqlite::Statement<'_>,
    values: &[SqlValue],
    table: &str,
) -> Result<(), String> {
    let mut rows = insert
        .query(params_from_iter(values))
        .map_err(|error| error.to_string())?;
    let row = rows
        .next()
        .map_err(|error| error.to_string())?
        .ok_or_else(|| format!("Incompatible schema: {table} rejected a row"))?;
    for (index, expected) in values.iter().enumerate() {
        if row.get_ref(index).map_err(|error| error.to_string())? != expected.into() {
            return Err(format!(
                "Incompatible schema: {table} changed column {index}"
            ));
        }
    }
    if rows.next().map_err(|error| error.to_string())?.is_some() {
        return Err(format!("Incompatible schema: {table} returned extra rows"));
    }
    Ok(())
}

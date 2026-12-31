//! The per-installation cache contains only opaque lookup keys, upstream references and expiry times.
//! It is deliberately separate from Provider sync, account archives and conversation history.
use super::cache::{Key, Reference};
use rusqlite::{params, Connection, OptionalExtension};
use std::{cell::RefCell, path::PathBuf, time::Duration};

const FILE: &str = "provider-image-references.sqlite3";
const MAX_ROWS: i64 = 4096;

thread_local! {
    static DIRECTORY: RefCell<Option<PathBuf>> = const { RefCell::new(None) };
}

/// The same worker can service requests for different app profiles in tests and headless deployments.
pub(in crate::local_proxy) struct RequestScope(Option<PathBuf>);

impl RequestScope {
    pub(in crate::local_proxy) fn enter(directory: Option<PathBuf>) -> Self {
        Self(DIRECTORY.replace(directory))
    }
}

impl Drop for RequestScope {
    fn drop(&mut self) {
        DIRECTORY.set(self.0.take());
    }
}

fn connection() -> Option<Connection> {
    let directory = DIRECTORY.with_borrow(Clone::clone)?;
    // Cache I/O is optional. Read-only profiles still get in-process reuse.
    std::fs::create_dir_all(&directory).ok()?;
    let connection = Connection::open(directory.join(FILE)).ok()?;
    connection.busy_timeout(Duration::from_millis(500)).ok()?;
    connection
        .execute_batch(
            "CREATE TABLE IF NOT EXISTS image_refs (
            lookup BLOB PRIMARY KEY, reference TEXT NOT NULL, expires INTEGER NOT NULL
        ) WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS image_refs_expiry ON image_refs(expires);",
        )
        .ok()?;
    Some(connection)
}

pub(super) fn load(key: &Key, now: i64) -> Option<Reference> {
    connection()?
        .query_row(
            "SELECT reference, expires FROM image_refs WHERE lookup = ?1 AND expires > ?2",
            params![key, now],
            |row| {
                Ok(Reference {
                    id: row.get(0)?,
                    expires: row.get(1)?,
                })
            },
        )
        .optional()
        .ok()
        .flatten()
}

pub(super) fn save(key: &Key, value: &Reference, now: i64) {
    let Some(mut connection) = connection() else {
        return;
    };
    let result = (|| -> rusqlite::Result<()> {
        let tx = connection.transaction()?;
        tx.execute(
            "INSERT OR REPLACE INTO image_refs (lookup, reference, expires) VALUES (?1, ?2, ?3)",
            params![key, value.id, value.expires],
        )?;
        tx.execute("DELETE FROM image_refs WHERE expires <= ?1", [now])?;
        tx.execute(
            "DELETE FROM image_refs WHERE lookup IN (
                SELECT lookup FROM image_refs ORDER BY expires DESC LIMIT -1 OFFSET ?1
            )",
            [MAX_ROWS],
        )?;
        tx.commit()
    })();
    if result.is_err() {
        super::event("cache_write_failed");
    }
}

pub(super) fn forget(key: &Key, id: &str) {
    let Some(connection) = connection() else {
        return;
    };
    if connection
        .execute(
            "DELETE FROM image_refs WHERE lookup = ?1 AND reference = ?2",
            params![key, id],
        )
        .is_err()
    {
        super::event("cache_delete_failed");
    }
}

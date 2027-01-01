#[derive(Debug)]
enum ProxyHistoryError {
    Io(io::Error),
    Database(rusqlite::Error),
    Json(serde_json::Error),
    Lock,
    Version,
    Attachment,
    HeaderEncryption,
}

impl std::fmt::Display for ProxyHistoryError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("Conversation history is unavailable")
    }
}

impl std::error::Error for ProxyHistoryError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Io(error) => Some(error),
            Self::Database(error) => Some(error),
            Self::Json(error) => Some(error),
            _ => None,
        }
    }
}

impl From<io::Error> for ProxyHistoryError {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}
impl From<rusqlite::Error> for ProxyHistoryError {
    fn from(error: rusqlite::Error) -> Self {
        Self::Database(error)
    }
}
impl From<serde_json::Error> for ProxyHistoryError {
    fn from(error: serde_json::Error) -> Self {
        Self::Json(error)
    }
}

type ProxyHistoryResult<T> = Result<T, ProxyHistoryError>;

struct ProxyHistoryStore {
    connection: Mutex<Connection>,
    attachments: PathBuf,
}

struct ProxyHistorySnapshot {
    session: ProxySessionState,
    request: Option<ProxySessionRequestState>,
}

impl ProxyHistoryStore {
    fn open(root: &Path) -> ProxyHistoryResult<Self> {
        let attachments = root.join("attachments");
        fs::create_dir_all(&attachments)?;
        let connection = Connection::open(root.join("history.sqlite3"))?;
        connection.busy_timeout(Duration::from_secs(2))?;
        initialize_proxy_history_schema(&connection)?;
        // A request left open by the previous process must not appear to still be running.
        connection.execute("UPDATE requests SET interrupted = 1 WHERE finished = 0", [])?;
        let store = Self {
            connection: Mutex::new(connection),
            attachments,
        };
        store.remove_unreferenced_attachments()?;
        Ok(store)
    }

    fn sessions(&self) -> ProxyHistoryResult<Vec<ProxySessionState>> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| ProxyHistoryError::Lock)?;
        let mut statement =
            connection.prepare("SELECT metadata FROM sessions ORDER BY last_seen DESC")?;
        let rows = statement.query_map([], |row| row.get::<_, String>(0))?;
        rows.map(|row| Ok(serde_json::from_str(&row?)?)).collect()
    }

    #[cfg(test)]
    fn requests(&self, session_id: &str) -> ProxyHistoryResult<Vec<ProxySessionRequestState>> {
        self.read_requests(session_id, false, ProxyHistoryView::Full)
    }

    fn read_requests(
        &self,
        session_id: &str,
        include_deleted: bool,
        view: ProxyHistoryView,
    ) -> ProxyHistoryResult<Vec<ProxySessionRequestState>> {
        let rows = {
            let connection = self
                .connection
                .lock()
                .map_err(|_| ProxyHistoryError::Lock)?;
            let read =
                |row: &rusqlite::Row<'_>| Ok((row.get::<_, String>(0)?, row.get::<_, bool>(1)?));
            if let Some(id) = view.request_id() {
                // An optional-ID OR predicate prevents SQLite from using the full primary key.
                connection
                    .query_row(
                        "SELECT content, interrupted FROM requests
                         WHERE session_id=?1 AND request_id=?2 AND (?3 OR deleted=0)",
                        params![session_id, id, include_deleted],
                        read,
                    )
                    .optional()?
                    .into_iter()
                    .collect::<Vec<_>>()
            } else {
                let mut statement = connection.prepare(
                    "SELECT CASE WHEN ?4 THEN json_remove(content,'$.conversation','$.response')
                             ELSE content END, interrupted
                     FROM requests WHERE session_id=?1 AND (?3 OR deleted=0)
                     ORDER BY request_id DESC LIMIT ?2",
                )?;
                let rows = statement.query_map(
                    params![
                        session_id,
                        PROXY_SESSION_REQUEST_KEEP_ROWS as u64,
                        include_deleted,
                        matches!(view, ProxyHistoryView::Summary)
                    ],
                    read,
                )?;
                rows.collect::<Result<Vec<_>, _>>()?
            }
        };
        rows.into_iter()
            .map(|(content, interrupted)| {
                let mut request: ProxySessionRequestState = serde_json::from_str(&content)?;
                request.interrupted |= interrupted;
                Ok(request)
            })
            .collect()
    }

    fn save_with(
        &self,
        snapshot: impl FnOnce() -> ProxyHistoryResult<Option<ProxyHistorySnapshot>>,
    ) -> ProxyHistoryResult<()> {
        // The OS credential store can block on first use. Never access it under a history lock.
        let header_key = session_http::storage_key();
        // Serialize writers before taking a memory snapshot, so an older callback cannot
        // overwrite newer session totals. Callers must release the session lock first.
        let mut connection = self
            .connection
            .lock()
            .map_err(|_| ProxyHistoryError::Lock)?;
        if let Some(mut snapshot) = snapshot()? {
            if let Some(request) = &mut snapshot.request {
                request.restore_for_write(&connection, &snapshot.session.id)?;
            }
            write_proxy_history_snapshot(&mut connection, &snapshot, header_key)?;
            if let Some(request) = &snapshot.request {
                request.release_committed_bodies(&snapshot.session.id)?;
            }
        }
        Ok(())
    }
}

fn initialize_proxy_history_schema(connection: &Connection) -> ProxyHistoryResult<()> {
    let version: u32 = connection.pragma_query_value(None, "user_version", |row| row.get(0))?;
    if version > 1 {
        return Err(ProxyHistoryError::Version);
    }
    connection.execute_batch(
        "PRAGMA journal_mode=WAL;
         PRAGMA synchronous=FULL;
         PRAGMA foreign_keys=ON;
         CREATE TABLE IF NOT EXISTS sessions (
             id TEXT PRIMARY KEY, last_seen INTEGER NOT NULL, metadata TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS requests (
             session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
             request_id INTEGER NOT NULL, content TEXT NOT NULL,
             finished INTEGER NOT NULL, interrupted INTEGER NOT NULL DEFAULT 0,
             deleted INTEGER NOT NULL DEFAULT 0, header_snapshot BLOB,
             PRIMARY KEY(session_id, request_id)
         );
         CREATE TABLE IF NOT EXISTS attachments (
             id TEXT PRIMARY KEY, media_type TEXT, remote_url TEXT
         );
         CREATE TABLE IF NOT EXISTS request_attachments (
             session_id TEXT NOT NULL, request_id INTEGER NOT NULL, attachment_id TEXT NOT NULL,
             PRIMARY KEY(session_id, request_id, attachment_id),
             FOREIGN KEY(session_id, request_id) REFERENCES requests(session_id, request_id) ON DELETE CASCADE
         );
         CREATE INDEX IF NOT EXISTS attachment_references ON request_attachments(attachment_id);
         PRAGMA user_version=1;"
    )?;
    // Older v1 databases have no deletion marker. Adding a constant default avoids a table rewrite.
    let has_marker: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('requests') WHERE name='deleted')",
        [],
        |row| row.get(0),
    )?;
    if !has_marker {
        connection.execute_batch("ALTER TABLE requests ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0")?;
    }
    let has_headers: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('requests') WHERE name='header_snapshot')",
        [],
        |row| row.get(0),
    )?;
    if !has_headers {
        connection.execute_batch("ALTER TABLE requests ADD COLUMN header_snapshot BLOB")?;
    }
    Ok(())
}

fn write_proxy_history_snapshot(
    connection: &mut Connection,
    snapshot: &ProxyHistorySnapshot,
    header_key: Option<&session_http::Key>,
) -> ProxyHistoryResult<()> {
    let transaction = connection.transaction()?;
    let session = &snapshot.session;
    transaction.execute(
        "INSERT INTO sessions(id, last_seen, metadata) VALUES(?1, ?2, ?3)
         ON CONFLICT(id) DO UPDATE SET last_seen=excluded.last_seen, metadata=excluded.metadata",
        params![
            session.id,
            session.last_seen_at,
            serde_json::to_string(session)?
        ],
    )?;
    if let Some(request) = &snapshot.request {
        let headers = header_key.zip(request.header_details.as_ref())
            .map(|(key, details)| session_http::seal(key, &session.id, request.id, details))
            .transpose()
            .map_err(|_| ProxyHistoryError::HeaderEncryption)?;
        write_proxy_history_request(&transaction, &session.id, request, headers)?;
    }
    transaction.execute(
        "DELETE FROM requests WHERE session_id=?1 AND request_id NOT IN
         (SELECT request_id FROM requests WHERE session_id=?1 ORDER BY request_id DESC LIMIT ?2)",
        params![session.id, PROXY_SESSION_REQUEST_KEEP_ROWS as u64],
    )?;
    transaction.commit()?;
    Ok(())
}

fn write_proxy_history_request(
    connection: &Connection,
    session_id: &str,
    request: &ProxySessionRequestState,
    headers: Option<Vec<u8>>,
) -> ProxyHistoryResult<()> {
    let written = connection.execute(
        "INSERT INTO requests(session_id, request_id, content, finished, interrupted, header_snapshot)
         VALUES(?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(session_id, request_id) DO UPDATE SET content=excluded.content,
         finished=excluded.finished, interrupted=excluded.interrupted, header_snapshot=excluded.header_snapshot
         WHERE requests.deleted=0",
        params![session_id, request.id, serde_json::to_string(request)?,
            request.response_time_ms.is_some() || request.interrupted, request.interrupted, headers],
    )?;
    if written == 0 {
        return Ok(());
    }
    connection.execute(
        "DELETE FROM request_attachments WHERE session_id=?1 AND request_id=?2",
        params![session_id, request.id],
    )?;
    for attachment in request
        .input_attachments
        .iter()
        .chain(&request.output_attachments)
    {
        connection.execute(
            "INSERT OR IGNORE INTO request_attachments VALUES(?1, ?2, ?3)",
            params![session_id, request.id, attachment.id],
        )?;
    }
    Ok(())
}

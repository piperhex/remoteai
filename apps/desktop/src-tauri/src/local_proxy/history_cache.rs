//! The registry keeps timing and usage for every retained request. Only active or
//! uncommitted requests need their potentially multi-megabyte bodies in memory.
use super::{
    proxy_sessions, CapturedConversation, ProxyHistoryError, ProxyHistoryResult,
    ProxySessionRequestState, ProxySessionState,
};
use rusqlite::{params, Connection};
use std::sync::Arc;

#[derive(Clone, Copy, Default)]
pub(super) struct RequestHistory {
    revision: u64,
    stored_revision: Option<u64>,
    response_replaced: bool,
}

impl ProxySessionState {
    /// Mark a change under the same lock as the mutation. A writer can be committing
    /// an earlier snapshot when a final response or accounting callback arrives.
    pub(super) fn request_mut(&mut self, id: u64) -> Option<&mut ProxySessionRequestState> {
        // A trailing stream callback must not repopulate an already cleared body.
        if id <= self.deleted_through {
            return None;
        }
        let request = self.requests.iter_mut().find(|request| request.id == id)?;
        request.history.revision = request.history.revision.wrapping_add(1);
        Some(request)
    }
}

impl ProxySessionRequestState {
    pub(super) fn replace_response(&mut self, response: CapturedConversation, truncated: bool) {
        self.history.response_replaced = true;
        self.response = response.text.map(Arc::new);
        self.output_attachments = response.attachments;
        self.response_truncated = truncated;
    }

    pub(super) fn bodies_on_disk(&self) -> bool {
        self.history.stored_revision.is_some()
    }

    pub(super) fn is_durable(&self) -> bool {
        self.history.stored_revision == Some(self.history.revision)
    }

    /// Merge late metadata with the saved payload, preserving even an explicitly
    /// empty replacement response. The input never changes after admission.
    pub(super) fn restore_bodies(&mut self, stored: Self) {
        self.conversation = stored.conversation;
        if !self.history.response_replaced {
            self.response = stored.response;
        }
    }

    /// Only a late update to a finished request needs a read before a write.
    pub(super) fn restore_for_write(
        &mut self,
        connection: &Connection,
        session: &str,
    ) -> ProxyHistoryResult<()> {
        if self.bodies_on_disk() {
            let json: String = connection.query_row(
                "SELECT content FROM requests WHERE session_id=?1 AND request_id=?2 AND deleted=0",
                params![session, self.id],
                |row| row.get(0),
            )?;
            self.restore_bodies(serde_json::from_str(&json)?);
        }
        Ok(())
    }

    /// Called after COMMIT, still under the store lock so cleanup cannot reuse the ID.
    pub(super) fn release_committed_bodies(&self, session: &str) -> ProxyHistoryResult<()> {
        if self.response_time_ms.is_none() {
            return Ok(());
        }
        let mut sessions = proxy_sessions()
            .lock()
            .map_err(|_| ProxyHistoryError::Lock)?;
        let Some(live) = sessions
            .get_mut(session)
            .and_then(|state| state.requests.iter_mut().find(|row| row.id == self.id))
        else {
            return Ok(());
        };
        if live.history.revision != self.history.revision {
            return Ok(());
        }
        live.history.stored_revision = Some(self.history.revision);
        live.history.response_replaced = false;
        let bodies = (live.conversation.take(), live.response.take());
        drop(sessions);
        drop(bodies);
        Ok(())
    }
}

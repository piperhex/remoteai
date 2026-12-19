//! Only the history worker writes the encrypted column. Polls and body reads never load it.
use super::{proxy_sessions, HeaderDetails};
use crate::local_proxy::{ProxyHistoryStore, PROXY_HISTORY};
use aes_gcm::{
    aead::{Aead, Payload},
    Aes256Gcm, KeyInit, Nonce,
};
use rusqlite::{params, OptionalExtension};
use std::{
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};
use zeroize::Zeroizing;

const KEY_BYTES: usize = 32;
const NONCE_BYTES: usize = 12;
const KEY_RETRY_DELAY: Duration = Duration::from_secs(30);
pub(in crate::local_proxy) type Key = Zeroizing<[u8; KEY_BYTES]>;

#[derive(Debug, thiserror::Error)]
#[error("proxy.headerDetailsUnavailable")]
pub(in crate::local_proxy) struct Unavailable;

#[cfg(not(test))]
fn device_key() -> Result<Key, Unavailable> {
    let entry =
        keyring::Entry::new("remoteai.proxy-history", "headers-v1").map_err(|_| Unavailable)?;
    match entry.get_secret() {
        Ok(bytes) => {
            let bytes = Zeroizing::new(bytes);
            Ok(Zeroizing::new(
                bytes.as_slice().try_into().map_err(|_| Unavailable)?,
            ))
        }
        Err(keyring::Error::NoEntry) => {
            let key = Zeroizing::new(rand::random::<[u8; KEY_BYTES]>());
            entry.set_secret(key.as_ref()).map_err(|_| Unavailable)?;
            Ok(key)
        }
        Err(_) => Err(Unavailable),
    }
}

#[cfg(test)]
fn device_key() -> Result<Key, Unavailable> {
    // Tests must never read or modify the user's credential store.
    Ok(Zeroizing::new([71; KEY_BYTES]))
}

pub(in crate::local_proxy) fn storage_key() -> Option<&'static Key> {
    static KEY: OnceLock<Key> = OnceLock::new();
    static RETRY_AFTER: Mutex<Option<Instant>> = Mutex::new(None);
    if let Some(key) = KEY.get() {
        return Some(key);
    }
    // Serialize first use, but allow a keychain locked at startup to recover later. Rate limit
    // failures so that an unavailable store doesn't trigger a prompt on every history update.
    let mut retry_after = RETRY_AFTER.lock().ok()?;
    if retry_after.is_some_and(|deadline| Instant::now() < deadline) {
        return None;
    }
    if KEY.get().is_none() {
        let Ok(key) = device_key() else {
            *retry_after = Some(Instant::now() + KEY_RETRY_DELAY);
            eprintln!("Proxy header history is available in memory only");
            return None;
        };
        let _ = KEY.set(key);
    }
    KEY.get()
}

fn associated_data(session: &str, request: u64) -> String {
    format!("proxy-headers-v1/{request}/{session}")
}

pub(in crate::local_proxy) fn seal(
    key: &Key,
    session: &str,
    request: u64,
    details: &HeaderDetails,
) -> Result<Vec<u8>, Unavailable> {
    let bytes = Zeroizing::new(serde_json::to_vec(details).map_err(|_| Unavailable)?);
    let cipher = Aes256Gcm::new_from_slice(key.as_ref()).map_err(|_| Unavailable)?;
    let nonce = rand::random::<[u8; NONCE_BYTES]>();
    let data = cipher
        .encrypt(
            Nonce::from_slice(&nonce),
            Payload {
                msg: &bytes,
                aad: associated_data(session, request).as_bytes(),
            },
        )
        .map_err(|_| Unavailable)?;
    let mut blob = nonce.to_vec();
    blob.extend(data);
    Ok(blob)
}

fn open(key: &Key, session: &str, request: u64, blob: &[u8]) -> Result<HeaderDetails, Unavailable> {
    let (nonce, data) = blob.split_at_checked(NONCE_BYTES).ok_or(Unavailable)?;
    let cipher = Aes256Gcm::new_from_slice(key.as_ref()).map_err(|_| Unavailable)?;
    let bytes = cipher
        .decrypt(
            Nonce::from_slice(nonce),
            Payload {
                msg: data,
                aad: associated_data(session, request).as_bytes(),
            },
        )
        .map_err(|_| Unavailable)?;
    serde_json::from_slice(&Zeroizing::new(bytes)).map_err(|_| Unavailable)
}

fn stored(
    store: &ProxyHistoryStore,
    session: &str,
    request: u64,
) -> Result<HeaderDetails, Unavailable> {
    let blob: Vec<u8> = store
        .connection
        .lock()
        .map_err(|_| Unavailable)?
        .query_row(
            "SELECT header_snapshot FROM requests
             WHERE session_id=?1 AND request_id=?2 AND deleted=0 AND header_snapshot IS NOT NULL",
            params![session, request],
            |row| row.get(0),
        )
        .optional()
        .map_err(|_| Unavailable)?
        .ok_or(Unavailable)?;
    open(storage_key().ok_or(Unavailable)?, session, request, &blob)
}

fn live(session: &str, request: u64) -> Result<Option<Arc<HeaderDetails>>, Unavailable> {
    let sessions = proxy_sessions().lock().map_err(|_| Unavailable)?;
    let state = sessions.get(session).ok_or(Unavailable)?;
    if request <= state.deleted_through || request > state.request_count {
        return Err(Unavailable);
    }
    Ok(state
        .requests
        .iter()
        .find(|row| row.id == request)
        .and_then(|row| row.header_details.clone()))
}

pub(in crate::local_proxy) fn load(
    session: &str,
    request: u64,
) -> Result<HeaderDetails, Unavailable> {
    if let Some(details) = live(session, request)? {
        return Ok((*details).clone());
    }
    let details = stored(PROXY_HISTORY.get().ok_or(Unavailable)?, session, request)?;
    // Cleanup can commit while we are reading the row. Check visibility again before delivery.
    live(session, request)?;
    Ok(details)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::local_proxy::{
        begin_proxy_session_request, capture_proxy_history_snapshot, proxy_sessions, session_http,
        write_proxy_history_snapshot,
    };

    #[test]
    fn encrypted_headers_survive_reopen_without_entering_request_json() {
        let directory = tempfile::tempdir().unwrap();
        let store = ProxyHistoryStore::open(directory.path()).unwrap();
        let session = uuid::Uuid::new_v4().to_string();
        let fields = [
            ("thread-id".to_owned(), session.clone()),
            (
                "Proxy-Authorization".to_owned(),
                "Basic fixture-value".into(),
            ),
            ("X-Long".to_owned(), "0123456789".repeat(2000)),
        ];
        let guard = begin_proxy_session_request(&fields, None, b"{}", None);
        let id = guard.request_id();
        session_http::record_wire_headers(
            &guard,
            b"HTTP/1.1 200 OK\r\nSet-Cookie: fixture-value\r\nSet-Cookie: another\r\n\r\n",
        );
        drop(guard);
        store
            .save_with(|| capture_proxy_history_snapshot(&session, Some(id)))
            .unwrap();
        proxy_sessions().lock().unwrap().remove(&session);
        drop(store);
        let store = ProxyHistoryStore::open(directory.path()).unwrap();
        let (json, blob): (String, Vec<u8>) = store
            .connection
            .lock()
            .unwrap()
            .query_row("SELECT content, header_snapshot FROM requests", [], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .unwrap();
        assert!(!json.contains("fixture-value"));
        assert!(!String::from_utf8_lossy(&blob).contains("fixture-value"));
        let restored = stored(&store, &session, id).unwrap();
        assert_eq!(restored.request_headers, fields);
        assert_eq!(restored.response_headers.len(), 2);
        assert_eq!(restored.response_headers[0].1, "fixture-value");
        assert_eq!(restored.response_headers[1].1, "another");
    }

    #[test]
    fn header_blob_is_bound_to_one_request_and_session() {
        let key = device_key().unwrap();
        let mut blob = seal(&key, "one", 3, &HeaderDetails::default()).unwrap();
        assert!(open(&key, "two", 3, &blob).is_err());
        assert!(open(&key, "one", 4, &blob).is_err());
        assert!(open(&key, "one", 3, &blob[..4]).is_err());
        blob[0] ^= 1;
        assert!(open(&key, "one", 3, &blob).is_err());
    }

    #[test]
    fn unavailable_key_leaves_credentials_only_in_memory() {
        let directory = tempfile::tempdir().unwrap();
        let store = ProxyHistoryStore::open(directory.path()).unwrap();
        let session = uuid::Uuid::new_v4().to_string();
        let headers = [
            ("thread-id".to_owned(), session.clone()),
            (
                "Authorization".to_owned(),
                "Bearer fixture-unavailable".to_owned(),
            ),
        ];
        let guard = begin_proxy_session_request(&headers, None, b"{}", None);
        let id = guard.request_id();
        let snapshot = capture_proxy_history_snapshot(&session, Some(id))
            .unwrap()
            .unwrap();
        write_proxy_history_snapshot(&mut store.connection.lock().unwrap(), &snapshot, None)
            .unwrap();
        let (json, missing): (String, bool) = store
            .connection
            .lock()
            .unwrap()
            .query_row(
                "SELECT content, header_snapshot IS NULL FROM requests",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert!(missing);
        assert!(!json.contains("fixture-unavailable"));
        assert!(stored(&store, &session, id).is_err());
        assert_eq!(load(&session, id).unwrap().request_headers, headers);
        drop(guard);
        proxy_sessions().lock().unwrap().remove(&session);
    }
}

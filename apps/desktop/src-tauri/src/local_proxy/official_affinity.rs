//! Keep official routing state separate from the shared HTTP connection pool and from client credentials.
use super::{header_value, is_responses_url, official_url, proxy_session_id, OfficialHttpRequest};
use reqwest::{
    cookie::{CookieStore, Jar},
    header::{HeaderMap, HeaderValue, COOKIE, SET_COOKIE},
    Method, StatusCode, Url,
};
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex, OnceLock},
};
use tauri::{AppHandle, Manager, Runtime};

pub(super) const TURN_STATE: &str = "x-codex-turn-state";
const MAX_ACCOUNTS: usize = 128;
const MAX_TURNS: usize = 512;
const MAX_STATE_BYTES: usize = 16 * 1024;

#[derive(Default)]
struct Store {
    cookies: VecDeque<(String, Arc<Jar>)>,
    turns: VecDeque<(TurnKey, Arc<OnceLock<HeaderValue>>)>,
}

#[derive(PartialEq, Eq)]
struct TurnKey {
    account: String,
    thread: String,
    turn: String,
}

/// Clones share state for in-flight requests, even if a busy proxy evicts an idle entry.
#[derive(Clone)]
pub(super) struct Affinity {
    cookies: Arc<Jar>,
    turn: Option<Arc<OnceLock<HeaderValue>>>,
}

impl Affinity {
    pub(super) fn for_request<R: Runtime>(
        app: &AppHandle<R>,
        account: &str,
        request: &OfficialHttpRequest<'_>,
    ) -> Option<Self> {
        // The canonical base ends in a slash. Only the official route may create this context.
        if account.is_empty() || !request.url.starts_with(&official_url("")) {
            return None;
        }
        let key = turn_key(account, request);
        let state = app.try_state::<Mutex<Store>>().unwrap_or_else(|| {
            // manage keeps the first instance when concurrent requests initialize the store.
            app.manage(Mutex::new(Store::default()));
            app.state()
        });
        let mut store = state.lock().unwrap_or_else(|error| error.into_inner());
        Some(Self {
            cookies: recent(&mut store.cookies, account.to_owned(), MAX_ACCOUNTS),
            turn: key.map(|key| recent(&mut store.turns, key, MAX_TURNS)),
        })
    }

    /// Recompute the Cookie header on each hop. Redirects may change the path or replace cookies.
    pub(super) fn apply(&self, url: &Url, method: &Method, headers: &mut HeaderMap) {
        if let Some(mut cookies) = self.cookies.cookies(url) {
            cookies.set_sensitive(true);
            headers.insert(COOKIE, cookies);
        }
        if let Some(state) = self.turn_for(url, method).and_then(OnceLock::get) {
            headers.insert(TURN_STATE, state.clone());
        }
    }

    pub(super) fn observe(
        &self,
        url: &Url,
        method: &Method,
        status: StatusCode,
        headers: &HeaderMap,
    ) {
        if headers.contains_key(SET_COOKIE) {
            let mut cookies = headers
                .get_all(SET_COOKIE)
                .iter()
                .filter(|value| allowed_cookie(value));
            self.cookies.set_cookies(&mut cookies, url);
        }
        if !status.is_success() {
            return;
        }
        let Some(turn) = self.turn_for(url, method) else {
            return;
        };
        let Some(value) = headers.get(TURN_STATE).filter(|v| {
            v.len() <= MAX_STATE_BYTES && v.to_str().is_ok_and(|text| !text.trim().is_empty())
        }) else {
            return;
        };
        // Codex uses the first successful response's token for the rest of this turn.
        turn.get_or_init(|| {
            let mut state = value.clone();
            state.set_sensitive(true);
            state
        });
    }

    fn turn_for(&self, url: &Url, method: &Method) -> Option<&OnceLock<HeaderValue>> {
        self.turn
            .as_deref()
            .filter(|_| method == Method::POST && is_responses_url(url.path()))
    }
}

fn recent<K: Eq, T: Default>(entries: &mut VecDeque<(K, Arc<T>)>, key: K, limit: usize) -> Arc<T> {
    let existing = entries.iter().position(|(id, _)| id == &key);
    let value = existing
        .and_then(|index| entries.remove(index))
        .map(|(_, value)| value)
        .unwrap_or_default();
    entries.push_front((key, Arc::clone(&value)));
    entries.truncate(limit);
    value
}

fn turn_key(account: &str, request: &OfficialHttpRequest<'_>) -> Option<TurnKey> {
    if *request.method != tiny_http::Method::Post || !is_responses_url(request.url) {
        return None;
    }
    #[derive(serde::Deserialize)]
    struct Metadata {
        thread_id: Option<String>,
        session_id: Option<String>,
        turn_id: String,
    }
    let raw = header_value(request.headers, "x-codex-turn-metadata")?;
    let metadata: Metadata = serde_json::from_str(raw).ok()?;
    // A session spans many user turns. Never fall back to the session alone.
    let thread_header = header_value(request.headers, "thread-id").map(str::trim);
    if let (Some(explicit), Some(embedded)) = (thread_header, &metadata.thread_id) {
        if explicit != embedded {
            return None;
        }
    }
    let thread = metadata
        .thread_id
        .or_else(|| proxy_session_id(request.headers))
        .or(metadata.session_id)?;
    let turn = metadata.turn_id;
    if [&thread, &turn]
        .iter()
        .any(|id| id.trim().is_empty() || id.len() > super::MAX_CONTINUATION_SCOPE_ID_BYTES)
    {
        return None;
    }
    Some(TurnKey {
        account: account.into(),
        thread,
        turn,
    })
}

// Match the infrastructure allowlist in Codex CLI's chatgpt_cloudflare_cookies.rs.
fn allowed_cookie(value: &HeaderValue) -> bool {
    let Some((name, _)) = value.to_str().ok().and_then(|text| text.split_once('=')) else {
        return false;
    };
    let name = name.trim();
    matches!(
        name,
        "__oailb"
            | "__cf_bm"
            | "__cflb"
            | "__cfruid"
            | "__cfseq"
            | "__cfwaitingroom"
            | "_cfuvid"
            | "cf_clearance"
            | "cf_ob_info"
            | "cf_use_ob"
    ) || name.starts_with("cf_chl_")
}

#[cfg(test)]
mod tests;

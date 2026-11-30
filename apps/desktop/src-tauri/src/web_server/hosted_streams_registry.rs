use super::{HostedStream, CLOSED};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use rand::RngCore;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, OnceLock},
    time::Duration,
};

const MAX_STREAMS: usize = 64;
const REAP_INTERVAL: Duration = Duration::from_secs(5);
struct OwnedStream {
    token: String,
    stream: Arc<HostedStream>,
}

fn registry() -> &'static Mutex<HashMap<String, OwnedStream>> {
    static REGISTRY: OnceLock<Mutex<HashMap<String, OwnedStream>>> = OnceLock::new();
    REGISTRY.get_or_init(|| {
        std::thread::spawn(|| loop {
            std::thread::sleep(REAP_INTERVAL);
            reap();
        });
        Mutex::new(HashMap::new())
    })
}

pub(super) fn create() -> Result<(String, String, Arc<HostedStream>), String> {
    let mut sessions = registry().lock().map_err(|_| CLOSED.to_owned())?;
    if sessions.len() >= MAX_STREAMS {
        return Err(CLOSED.to_owned());
    }
    let mut secret = [0_u8; 32];
    rand::rng().fill_bytes(&mut secret);
    let token = URL_SAFE_NO_PAD.encode(secret);
    let id = uuid::Uuid::new_v4().to_string();
    let stream = Arc::new(HostedStream::new());
    sessions.insert(
        id.clone(),
        OwnedStream {
            token: token.clone(),
            stream: stream.clone(),
        },
    );
    Ok((id, token, stream))
}

pub(super) fn owned(id: &str, token: &str) -> Result<Arc<HostedStream>, String> {
    let sessions = registry().lock().map_err(|_| CLOSED.to_owned())?;
    let value = sessions.get(id).ok_or_else(|| CLOSED.to_owned())?;
    if !same_token(&value.token, token) {
        return Err(CLOSED.to_owned());
    }
    Ok(value.stream.clone())
}

pub(super) fn remove(id: &str) {
    let removed = registry()
        .lock()
        .ok()
        .and_then(|mut sessions| sessions.remove(id));
    if let Some(value) = removed {
        value.stream.close(CLOSED);
    }
}

fn reap() {
    let removed = match registry().lock() {
        Ok(mut sessions) => {
            let expired: Vec<_> = sessions
                .iter()
                .filter(|(_, value)| value.stream.expired())
                .map(|(id, _)| id.clone())
                .collect();
            expired
                .iter()
                .filter_map(|id| sessions.remove(id))
                .collect::<Vec<_>>()
        }
        Err(_) => return,
    };
    for value in removed {
        value.stream.close(CLOSED);
    }
}

pub(crate) fn shutdown() {
    let removed = match registry().lock() {
        Ok(mut sessions) => std::mem::take(&mut *sessions),
        Err(_) => return,
    };
    for value in removed.into_values() {
        value.stream.close(CLOSED);
    }
}

fn same_token(left: &str, right: &str) -> bool {
    if left.len() != right.len() {
        return false;
    }
    left.bytes()
        .zip(right.bytes())
        .fold(0_u8, |difference, (a, b)| difference | (a ^ b))
        == 0
}

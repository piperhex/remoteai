use super::*;
use futures_util::future::{AbortHandle, Abortable};
use std::{collections::HashMap, future::Future, sync::LazyLock, time::Instant};

type Key = (String, String, Uuid);
#[derive(Default)]
struct Operations {
    active: HashMap<Key, AbortHandle>,
    // Hosted commands can arrive out of order. Remember a cancel that beats its GET.
    cancelled: HashMap<Key, Instant>,
}
static OPERATIONS: LazyLock<tokio::sync::Mutex<Operations>> = LazyLock::new(Default::default);
const LIFETIME: Duration = Duration::from_secs(120);
const MAX_OPERATIONS: usize = 256;

fn key(identity: &GuiCloudIdentity, id: Uuid) -> Key {
    (identity.base_url.clone(), identity.user_id.clone(), id)
}

pub(super) async fn run<T>(
    identity: &GuiCloudIdentity,
    id: Option<Uuid>,
    operation: impl Future<Output = Result<T, String>>,
) -> Result<T, String> {
    let key = key(identity, id.unwrap_or_else(Uuid::new_v4));
    let (handle, registration) = AbortHandle::new_pair();
    {
        let mut ops = OPERATIONS.lock().await;
        ops.cancelled.retain(|_, at| at.elapsed() < LIFETIME);
        if ops.cancelled.remove(&key).is_some()
            || ops.active.contains_key(&key)
            || ops.active.len() >= MAX_OPERATIONS
        {
            return Err(UNAVAILABLE.into());
        }
        ops.active.insert(key.clone(), handle);
    }
    let result = tokio::time::timeout(LIFETIME, Abortable::new(operation, registration)).await;
    OPERATIONS.lock().await.active.remove(&key);
    result.map_err(|_| UNAVAILABLE)?.map_err(|_| UNAVAILABLE)?
}

pub(super) async fn cancel(identity: &GuiCloudIdentity, operation_id: Uuid) -> Result<(), String> {
    if identity.base_url.len() > 8192 || identity.user_id.len() > 256 {
        return Err(INVALID.into());
    }
    let key = key(identity, operation_id);
    let mut ops = OPERATIONS.lock().await;
    if let Some(active) = ops.active.get(&key) {
        active.abort();
    } else {
        ops.cancelled.retain(|_, at| at.elapsed() < LIFETIME);
        if ops.cancelled.len() >= MAX_OPERATIONS {
            return Err(UNAVAILABLE.into());
        }
        ops.cancelled.insert(key, Instant::now());
    }
    Ok(())
}

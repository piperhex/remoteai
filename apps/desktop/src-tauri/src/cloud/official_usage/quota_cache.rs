use super::*;
use std::collections::HashMap;

/// Both amounts come from the same limiting window used by the PC account view.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EstimatedOfficialQuota {
    pub(crate) remaining_usd: f64,
    pub(crate) capacity_usd: Option<f64>,
}

/// Quotas belong to a login generation. Old frames can only touch their retired epoch.
#[derive(Default, Debug)]
pub(in crate::cloud) struct QuotaCache {
    quotas: Option<HashMap<String, EstimatedOfficialQuota>>,
}

impl QuotaCache {
    fn selected(&self, ids: &[String]) -> Option<EstimatedOfficialQuota> {
        let quotas = self.quotas.as_ref()?;
        let mut result = EstimatedOfficialQuota {
            remaining_usd: 0.0,
            capacity_usd: Some(0.0),
        };
        if ids.is_empty() {
            return None;
        }
        for id in ids {
            let value = quotas.get(id)?;
            result.remaining_usd += value.remaining_usd;
            result.capacity_usd = result
                .capacity_usd
                .zip(value.capacity_usd)
                .map(|(left, right)| left + right);
        }
        if !result.remaining_usd.is_finite()
            || result.capacity_usd.is_some_and(|value| !value.is_finite())
        {
            return None;
        }
        Some(result)
    }
}

pub(in crate::cloud) fn save_quotas(credentials: &CloudCredentials, summary: &UsageSummary) {
    if let Some(session) = credentials.session.as_ref() {
        if let Ok(mut cache) = session.epoch.quotas.lock() {
            cache.quotas = Some(summary.available_quotas());
        }
    }
}

/// This path is used by local dashboard refreshes. It never starts a network operation.
pub(crate) fn cached_official_quota(
    app: &tauri::AppHandle,
    account_ids: &[String],
) -> Option<EstimatedOfficialQuota> {
    let epoch = credential_session::epoch(app).ok()?;
    let cache = epoch.quotas.try_lock().ok()?;
    cache.selected(account_ids)
}

#[cfg(test)]
#[path = "quota_cache_tests.rs"]
mod tests;

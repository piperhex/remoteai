use super::{Failure, Kind, Result, Selection};
use crate::{
    commands::list_accounts_blocking,
    local_proxy::fingerprint::{self, ProviderProbe},
    models::ProviderProfile,
    official_models::cached_model_names,
    providers::{list_provider_profiles, read_provider, DEFAULT_OFFICIAL_MODEL},
    storage::resolve_paths,
};
use serde::Serialize;
use tauri::{AppHandle, Runtime};

/// Never return profile configuration, URLs, headers, usage or any authentication fields.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Source {
    kind: Kind,
    id: String,
    name: String,
    model: String,
    models: Vec<String>,
}

fn provider_source(provider: ProviderProfile) -> Option<Source> {
    let models: Vec<_> = provider
        .models
        .iter()
        .filter(|model| fingerprint::supported(&provider, model))
        .cloned()
        .collect();
    let model = if models.contains(&provider.model) {
        provider.model
    } else {
        models.first()?.clone()
    };
    Some(Source {
        kind: Kind::Provider,
        id: provider.id,
        name: provider.name,
        model,
        models,
    })
}

pub(super) fn sources<R: Runtime>(app: &AppHandle<R>) -> Result<Vec<Source>> {
    let paths = resolve_paths(app).map_err(|_| Failure::Unavailable)?;
    let models = cached_model_names(&paths);
    let default = models
        .iter()
        .find(|m| *m == DEFAULT_OFFICIAL_MODEL)
        .or_else(|| models.first())
        .ok_or(Failure::Unavailable)?;
    let accounts = list_accounts_blocking(app.clone());
    let providers = list_provider_profiles(&paths);
    if accounts.is_err() && providers.is_err() {
        return Err(Failure::Unavailable);
    }
    // The official badge controls pool metadata access, not eligibility of a user's own Codex login.
    let mut items: Vec<_> = accounts
        .into_iter()
        .flatten()
        .filter(|account| account.account_source == "codex")
        .map(|account| Source {
            kind: Kind::Official,
            id: account.id,
            name: account.email,
            model: default.clone(),
            models: models.clone(),
        })
        .collect();
    items.extend(providers.into_iter().flatten().filter_map(provider_source));
    Ok(items)
}

pub(super) enum Probe {
    Official { id: String, model: String },
    Provider(ProviderProbe),
}

impl Probe {
    pub(super) fn send<R: Runtime>(&self, app: &AppHandle<R>, prompt: &str) -> Result<String> {
        let body = match self {
            Self::Official { id, model } => fingerprint::official(app, id, model, prompt)?,
            Self::Provider(provider) => provider.send(prompt)?,
        };
        super::reply::parse(&body)
    }
}

pub(super) fn prepare<R: Runtime>(app: &AppHandle<R>, target: Selection) -> Result<Probe> {
    let paths = resolve_paths(app).map_err(|_| Failure::Unavailable)?;
    match target.kind {
        Kind::Official => {
            if !cached_model_names(&paths).contains(&target.model) {
                return Err(Failure::Unsupported);
            }
            let accounts = list_accounts_blocking(app.clone()).map_err(|_| Failure::Unavailable)?;
            if !accounts
                .iter()
                .any(|a| a.account_source == "codex" && a.id == target.id)
            {
                return Err(Failure::Unavailable);
            }
            Ok(Probe::Official {
                id: target.id,
                model: target.model,
            })
        }
        Kind::Provider => {
            if crate::antigravity_accounts::is_id(&target.id) {
                return Err(Failure::Unsupported);
            }
            let profile = read_provider(&paths, &target.id).map_err(|_| Failure::Unavailable)?;
            if profile.id != target.id || !profile.models.contains(&target.model) {
                return Err(Failure::Unavailable);
            }
            ProviderProbe::new(profile, target.model).map(Probe::Provider)
        }
    }
}

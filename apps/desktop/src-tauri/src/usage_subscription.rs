//! The computer holding the upstream credentials schedules usage reads. Each view only
//! declares its interests. One scheduler merges all local and authenticated hosted views.
mod schedule;

use crate::codex_gui::web::{self, Observer};
use futures_util::{stream, StreamExt};
use schedule::{Schedule, Target};
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, sync::Arc, time::Instant};
use tauri::{AppHandle, Manager};
use tokio::sync::{Mutex, Notify};
use tokio_util::sync::CancellationToken;

const INVALID: &str = "Invalid usage subscription";
const MAX_TARGETS: usize = 4096;
const MAX_VIEWS: usize = 64;
const CONCURRENCY: usize = 6;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Interest {
    id: String,
    seconds: u64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct UsagePolicy {
    accounts: Vec<Interest>,
    providers: Vec<Interest>,
}

impl UsagePolicy {
    fn validate(&self) -> Result<(), String> {
        if self.accounts.len() + self.providers.len() > MAX_TARGETS
            || self.accounts.iter().chain(&self.providers).any(|item| {
                item.id.is_empty() || item.id.len() > 512 || !(1..=3600).contains(&item.seconds)
            })
        {
            return Err(INVALID.to_owned());
        }
        Ok(())
    }
}

struct View {
    observer: Observer,
    policy: UsagePolicy,
    removed: CancellationToken,
}

impl Drop for View {
    fn drop(&mut self) {
        self.removed.cancel();
    }
}

#[derive(Default)]
struct State {
    views: HashMap<Option<String>, View>,
    running: bool,
}

#[derive(Default)]
pub(crate) struct Registry {
    state: Mutex<State>,
    changed: Notify,
}

#[derive(Clone, Serialize)]
struct Balance<'a> {
    id: &'a str,
    balance: &'a crate::models::ProviderBalance,
}

impl Registry {
    async fn update(
        self: &Arc<Self>,
        app: AppHandle,
        observer: Observer,
        policy: Option<UsagePolicy>,
    ) -> Result<(), String> {
        let key = observer.connection_id();
        let mut state = self.state.lock().await;
        if let Some(policy) = policy {
            policy.validate()?;
            if !state.views.contains_key(&key) && state.views.len() >= MAX_VIEWS {
                return Err(INVALID.to_owned());
            }
            let removed = CancellationToken::new();
            state.views.insert(
                key.clone(),
                View {
                    observer: observer.clone(),
                    policy,
                    removed: removed.clone(),
                },
            );
            let registry = self.clone();
            tauri::async_runtime::spawn(async move {
                tokio::select! {
                    _ = removed.cancelled() => {}
                    _ = observer.cancelled() => {
                        let mut state = registry.state.lock().await;
                        if !removed.is_cancelled() {
                            state.views.remove(&key);
                            registry.changed.notify_one();
                        }
                    }
                }
            });
            if !state.running {
                state.running = true;
                tauri::async_runtime::spawn(self.clone().run(app));
            }
        } else {
            state.views.remove(&key);
        }
        self.changed.notify_one();
        Ok(())
    }

    async fn run(self: Arc<Self>, app: AppHandle) {
        let mut schedule = Schedule::default();
        loop {
            let now = Instant::now();
            let (due, next) = {
                let mut state = self.state.lock().await;
                if state.views.is_empty() {
                    state.running = false;
                    return;
                }
                schedule.plan(now, state.views.values().map(|view| &view.policy))
            };
            if !due.is_empty() {
                self.refresh(&app, due).await;
                continue;
            }
            if let Some(next) = next {
                tokio::select! {
                    _ = self.changed.notified() => {}
                    _ = tokio::time::sleep_until(next.into()) => {}
                }
            } else {
                self.changed.notified().await;
            }
        }
    }

    // Resolve IDs against server-owned listings. Never use untrusted IDs directly as paths.
    async fn refresh(&self, app: &AppHandle, due: Vec<Target>) {
        let mut targets = Vec::new();
        if due.iter().any(|item| matches!(item, Target::Account(_))) {
            if let Ok(rows) = crate::commands::list_accounts(app.clone()).await {
                targets.extend(rows.into_iter().map(|row| Target::Account(row.id)));
            }
        }
        if due.iter().any(|item| matches!(item, Target::Provider(_))) {
            if let Ok(rows) = crate::providers::list_providers(app.clone()).await {
                targets.extend(
                    rows.into_iter()
                        .filter(|row| row.balance_platform.is_some())
                        .map(|row| Target::Provider(row.id)),
                );
            }
        }
        let due = due.into_iter().collect::<std::collections::HashSet<_>>();
        stream::iter(targets.into_iter().filter(|target| due.contains(target)))
            .for_each_concurrent(CONCURRENCY, |target| async move {
                if self.observers(&target).await.is_empty() {
                    return;
                }
                match &target {
                    Target::Account(id) => {
                        let handle = app.clone();
                        let id = id.clone();
                        let _ = tauri::async_runtime::spawn_blocking(move || {
                            let upload = (!crate::claude_accounts::is_claude_id(&id))
                                .then(|| {
                                    crate::cloud::refreshed_account_uploader(&handle, &id).ok()
                                })
                                .flatten();
                            // This also emits accounts-changed, mirrored to the hosted event stream.
                            if crate::commands::refresh_usage_blocking(handle, id).is_ok() {
                                if let Some(upload) = upload {
                                    upload();
                                }
                            }
                        })
                        .await;
                    }
                    Target::Provider(id) => {
                        if let Ok(balance) =
                            crate::providers::query_provider_balance(app.clone(), id.clone()).await
                        {
                            for observer in self.observers(&target).await {
                                let _ = observer.send(
                                    app,
                                    "provider-balance-updated",
                                    Balance {
                                        id,
                                        balance: &balance,
                                    },
                                );
                            }
                        }
                    }
                }
            })
            .await;
    }

    async fn observers(&self, target: &Target) -> Vec<Observer> {
        self.state
            .lock()
            .await
            .views
            .values()
            .filter(|view| !view.observer.is_cancelled() && target.included(&view.policy))
            .map(|view| view.observer.clone())
            .collect()
    }
}

#[tauri::command]
pub(crate) async fn set_usage_subscription(
    webview: tauri::Webview,
    policy: Option<UsagePolicy>,
) -> Result<(), String> {
    if webview.label() != "main" || webview.window().label() != "main" {
        return Err(INVALID.to_owned());
    }
    subscribe(webview.app_handle().clone(), policy, None).await
}

pub(crate) async fn subscribe(
    app: AppHandle,
    policy: Option<UsagePolicy>,
    connection_id: Option<String>,
) -> Result<(), String> {
    let handle = app.clone();
    let observer = tauri::async_runtime::spawn_blocking(move || {
        web::observer(&handle, connection_id.as_deref())
    })
    .await
    .map_err(|_| INVALID.to_owned())??;
    let registry = app.state::<Arc<Registry>>().inner().clone();
    registry.update(app, observer, policy).await
}

//! Read-only machine status sources for the GUI event stream.
use serde::Deserialize;
use serde_json::Value;
use std::time::Duration;

#[derive(Deserialize)]
#[serde(
    tag = "operation",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Source {
    RemoteDesktopStatus {
        id: String,
        expires_at: Option<u64>,
    },
    #[cfg(any(windows, target_os = "macos"))]
    RemoteDesktopPrivacy {
        id: String,
        ticket: String,
    },
    ClaudeLogin {
        login_id: String,
    },
    HomeMigration,
    BrowserView {
        view: super::browser::View,
    },
    QuotaDisplay,
    RecentLatency,
    CodexConnection,
    ProxySessions,
    ProxyRequests {
        session_id: String,
    },
    ErrorLogs {
        limit: u32,
        source: Option<crate::error_logs::ErrorLogSource>,
    },
    AggregateApis,
    ScheduledTasks,
    CozeStatus,
    DreamSkinResources,
    ChromePluginStatus {
        home_id: String,
    },
    ComputerUseStatus {
        home_id: String,
    },
    RemoteCommandStatus {
        home_id: String,
    },
}

fn source(input: &Value) -> Option<Source> {
    let parsed = serde_json::from_value(input.clone()).ok()?;
    let invalid_handle = |value: &str| value.is_empty() || value.len() > 256;
    match &parsed {
        Source::BrowserView { view } if !view.valid() => None,
        Source::ClaudeLogin { login_id } => {
            let id = login_id.strip_prefix("oauth_").unwrap_or(login_id);
            (id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit())).then_some(parsed)
        }
        Source::RemoteDesktopStatus { id, .. } if invalid_handle(id) => None,
        #[cfg(any(windows, target_os = "macos"))]
        Source::RemoteDesktopPrivacy { id, ticket }
            if invalid_handle(id) || invalid_handle(ticket) =>
        {
            None
        }
        Source::ProxyRequests { session_id } if session_id.is_empty() || session_id.len() > 512 => {
            None
        }
        Source::ErrorLogs { limit, .. } if !(1..=200).contains(limit) => None,
        Source::ChromePluginStatus { home_id }
        | Source::ComputerUseStatus { home_id }
        | Source::RemoteCommandStatus { home_id }
            if home_id.is_empty() || home_id.len() > 512 =>
        {
            None
        }
        _ => Some(parsed),
    }
}

pub(super) fn supports(input: &Value) -> bool {
    source(input).is_some()
}

pub(super) fn hosted_allowed(input: &Value) -> bool {
    matches!(
        source(input),
        Some(
            Source::BrowserView { .. }
                | Source::ClaudeLogin { .. }
                | Source::DreamSkinResources
                | Source::QuotaDisplay
                | Source::RecentLatency
                | Source::CodexConnection
                | Source::ProxySessions
                | Source::ProxyRequests { .. }
                | Source::ErrorLogs { .. }
                | Source::AggregateApis
                | Source::ScheduledTasks
        )
    )
}

pub(super) fn period(input: &Value) -> Duration {
    match source(input) {
        Some(Source::RemoteDesktopStatus { .. }) => Duration::from_secs(2),
        #[cfg(any(windows, target_os = "macos"))]
        Some(Source::RemoteDesktopPrivacy { .. }) => Duration::from_millis(250),
        Some(Source::BrowserView { view }) => view.period(),
        Some(Source::HomeMigration) => Duration::from_secs(3),
        Some(Source::ScheduledTasks) => Duration::from_secs(10),
        Some(Source::QuotaDisplay) => Duration::from_millis(2500),
        Some(
            Source::RecentLatency
            | Source::ProxySessions
            | Source::ProxyRequests { .. }
            | Source::ErrorLogs { .. }
            | Source::AggregateApis,
        ) => Duration::from_secs(2),
        Some(Source::CozeStatus | Source::ClaudeLogin { .. }) => Duration::from_secs(1),
        Some(Source::DreamSkinResources) => Duration::from_millis(750),
        _ => Duration::from_secs(5),
    }
}

pub(super) async fn read(app: &tauri::AppHandle, input: &Value) -> Result<Value, String> {
    match source(input).ok_or("Invalid status subscription")? {
        Source::RemoteDesktopStatus { id, expires_at } => {
            // Renew only the existing authenticated lease. This source is never allowed on hosted sockets.
            if let Some(expires_at) = expires_at {
                crate::remote_desktop::remote_desktop_renew(id.clone(), expires_at).await?;
            }
            serde_json::to_value(
                crate::remote_desktop::stream::remote_desktop_stream_status(id).await?,
            )
        }
        #[cfg(any(windows, target_os = "macos"))]
        Source::RemoteDesktopPrivacy { id, ticket } => {
            // The caller can only observe an existing transaction, never request a display change.
            serde_json::to_value(
                crate::remote_desktop::stream::privacy::remote_desktop_privacy(
                    id,
                    None,
                    Some(ticket),
                    None,
                )
                .await?,
            )
        }
        Source::ClaudeLogin { login_id } => {
            return crate::claude_accounts::claude_account_request(
                app.clone(),
                crate::claude_accounts::Request::Poll { login_id },
            )
            .await;
        }
        Source::HomeMigration => {
            serde_json::to_value(crate::remoteai_home::remoteai_home_location(app.clone()).await?)
        }
        Source::BrowserView { view } => return view.read(app).await,
        Source::QuotaDisplay => {
            serde_json::to_value(crate::quota_display::get_quota_display_status(app.clone()).await?)
        }
        Source::RecentLatency => {
            serde_json::to_value(crate::local_proxy::get_recent_proxy_session_latency().await?)
        }
        Source::CodexConnection => {
            serde_json::to_value(crate::codex_connection::get_codex_connection_status().await?)
        }
        Source::ProxySessions => {
            serde_json::to_value(crate::local_proxy::list_proxy_sessions(app.clone()).await?)
        }
        // Never stream request bodies or headers. Users open those separately on demand.
        Source::ProxyRequests { session_id } => serde_json::to_value(
            crate::local_proxy::list_proxy_session_requests(
                app.clone(),
                session_id,
                Some(crate::local_proxy::ProxyHistoryView::Summary),
            )
            .await?,
        ),
        Source::ErrorLogs { limit, source } => serde_json::to_value(
            crate::error_logs::list_error_logs(
                Some(limit),
                None,
                source,
                Some(crate::error_logs::ErrorLogPagination {
                    page: 1,
                    snapshot_id: None,
                }),
            )
            .await?,
        ),
        Source::AggregateApis => {
            serde_json::to_value(crate::aggregate_api::list_aggregate_apis(app.clone()).await?)
        }
        Source::ScheduledTasks => serde_json::to_value(
            crate::codex_gui::scheduled_tasks::codex_gui_scheduled_tasks(
                app.clone(),
                crate::codex_gui::scheduled_tasks::TaskRequest::List,
            )
            .await?,
        ),
        Source::CozeStatus => {
            serde_json::to_value(crate::coze::commands::coze_status(app.clone()).await?)
        }
        Source::DreamSkinResources => {
            serde_json::to_value(crate::dream_skin::get_dream_skin_resources_status())
        }
        Source::ChromePluginStatus { home_id } => serde_json::to_value(
            crate::chrome_plugin::commands::chrome_plugin_status(app.clone(), home_id).await?,
        ),
        Source::ComputerUseStatus { home_id } => serde_json::to_value(
            crate::computer_use::commands::computer_use_status(app.clone(), home_id).await?,
        ),
        Source::RemoteCommandStatus { home_id } => serde_json::to_value(
            crate::remote_command::commands::remote_command_status(app.clone(), home_id).await?,
        ),
    }
    .map_err(|err| err.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn hosted_support_is_limited_to_read_only_views() {
        assert!(hosted_allowed(
            &json!({"operation":"proxyRequests","sessionId":"thread"})
        ));
        assert!(!supports(
            &json!({"operation":"proxyRequests","sessionId":"thread","view":"full"})
        ));
        assert!(!supports(
            &json!({"operation":"proxyRequests","sessionId":""})
        ));
        assert!(!supports(&json!({"operation":"errorLogs","limit":201})));
        assert!(!supports(&json!({"operation":"clearErrorLogs"})));
        assert!(!supports(
            &json!({"operation":"claudeLogin","loginId":"invalid"})
        ));
        assert!(hosted_allowed(&json!({
            "operation":"claudeLogin","loginId":"oauth_0123456789abcdef0123456789abcdef"
        })));
        assert!(!hosted_allowed(
            &json!({"operation":"chromePluginStatus","homeId":"local"})
        ));
        assert!(!hosted_allowed(&json!({"operation":"cozeStatus"})));
        assert!(!hosted_allowed(&json!({"operation":"homeMigration"})));
        assert!(hosted_allowed(&json!({"operation":"scheduledTasks"})));
    }
}

//! Web adapter: browser clipboard/downloads stay on the visiting device. Host opens are explicit UI actions.
use serde::Deserialize;
use serde_json::Value;
use std::path::PathBuf;
use tauri::AppHandle;

use super::{apps, FileAction, FileError, FileRequest, FileResponse, FileTarget, GuiState};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum HostedApplication {
    Default,
    Vscode,
    VisualStudio,
    Explorer,
    Terminal,
    GitBash,
    Wsl,
    AndroidStudio,
    Idea,
    Pycharm,
    Webstorm,
    Phpstorm,
}

impl From<HostedApplication> for apps::ApplicationId {
    fn from(application: HostedApplication) -> Self {
        match application {
            HostedApplication::Default => Self::Default,
            HostedApplication::Vscode => Self::Vscode,
            HostedApplication::VisualStudio => Self::VisualStudio,
            HostedApplication::Explorer => Self::Explorer,
            HostedApplication::Terminal => Self::Terminal,
            HostedApplication::GitBash => Self::GitBash,
            HostedApplication::Wsl => Self::Wsl,
            HostedApplication::AndroidStudio => Self::AndroidStudio,
            HostedApplication::Idea => Self::Idea,
            HostedApplication::Pycharm => Self::Pycharm,
            HostedApplication::Webstorm => Self::Webstorm,
            HostedApplication::Phpstorm => Self::Phpstorm,
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
enum HostedAction {
    Open { application: HostedApplication },
    Reveal {},
    CopyPath {},
    CopyContents {},
    Metadata {},
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct HostedRequest {
    target: FileTarget,
    action: HostedAction,
}

pub(crate) async fn applications() -> Result<Value, String> {
    let applications = super::codex_gui_file_applications().await?;
    let mut value =
        serde_json::to_value(applications).map_err(|_| FileError::Application.to_string())?;
    if let Some(items) = value.as_array_mut() {
        items.retain(|item| item["id"] != "other");
    }
    Ok(value)
}

pub(crate) async fn perform(
    app: AppHandle,
    state: &GuiState,
    request: HostedRequest,
) -> Result<FileResponse, String> {
    let source = super::paths::source(&request.target).map_err(|error| error.to_string())?;
    let workspace = super::workspace(state, &request.target, &source)
        .await
        .map_err(|error| error.to_string())?;
    let action = match request.action {
        HostedAction::Open { application } => FileAction::Open {
            application: application.into(),
        },
        HostedAction::Reveal {} => FileAction::Reveal {},
        HostedAction::CopyPath {} => FileAction::CopyPath {},
        HostedAction::CopyContents {} => FileAction::CopyContents {},
        HostedAction::Metadata {} => FileAction::Metadata {},
    };
    let request = FileRequest {
        target: request.target,
        action,
    };
    tauri::async_runtime::spawn_blocking(move || super::perform(&app, request, source, workspace))
        .await
        .map_err(|_| FileError::Open.to_string())?
        .map_err(|error| error.to_string())
}

pub(crate) async fn resolve_download(
    state: &GuiState,
    target: &FileTarget,
) -> Result<PathBuf, String> {
    super::resolve_target(state, target)
        .await
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn hosted_allowlist_cannot_write_host_clipboard_or_open_native_save_dialogs() {
        for action in [
            json!({"type":"copyFile"}),
            json!({"type":"saveAs"}),
            json!({"type":"open","application":"other"}),
            json!({"type":"copyContents","destination":"C:/secret"}),
        ] {
            assert!(serde_json::from_value::<HostedRequest>(json!({
                "target":{"path":"C:/test.txt"}, "action":action,
            }))
            .is_err());
        }
        for kind in ["copyPath", "copyContents", "metadata", "reveal"] {
            assert!(serde_json::from_value::<HostedRequest>(json!({
                "target":{"path":"C:/test.txt"}, "action":{"type":kind},
            }))
            .is_ok());
        }
    }
}

use super::{protocol::GuiEvent, web};
use crate::computer_use::InstallProgress;
use serde::Serialize;
use serde_json::json;
use std::path::PathBuf;
use tauri::AppHandle;

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum SetupStatus {
    Installing,
    Ready,
    Failed,
}

fn setup_event(status: SetupStatus, progress: Option<InstallProgress>) -> GuiEvent {
    let mut params = json!({ "computerUseSetup": status });
    if let Some(progress) = progress {
        params["computerUseProgress"] = json!(progress);
    }
    GuiEvent {
        method: "computerUse/setup".into(),
        params,
        id: None,
    }
}

fn publish(app: &AppHandle, status: SetupStatus, progress: Option<InstallProgress>) {
    web::publish(app, "codex-gui-event", setup_event(status, progress));
}

pub(super) async fn prepare(app: AppHandle, home: PathBuf) {
    let worker_app = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let report = |progress| publish(&worker_app, SetupStatus::Installing, Some(progress));
        crate::computer_use::setup_gui(
            &worker_app,
            &home,
            |kind| {
                report(InstallProgress::Preparing);
                // CUA upgrades must not trigger installation of a separate desktop service.
                if matches!(kind, crate::computer_use::SetupKind::FirstInstall) {
                    #[cfg(windows)]
                    super::unattended_setup::start(worker_app.clone());
                }
            },
            &report,
        )?;
        #[cfg(windows)]
        if let Err(error) =
            crate::computer_use::administrator::prepare_gui(Some(&worker_app), &home)
        {
            // Cancellation leaves normal CUA available; do not turn a declined UAC prompt into a failed installation.
            eprintln!("Computer Use administrator authorization unavailable: {error}");
        }
        Ok::<_, crate::computer_use::ComputerError>(())
    })
    .await;
    match result {
        Ok(Ok(())) => publish(&app, SetupStatus::Ready, None),
        result => {
            eprintln!("Computer Use automatic setup failed: {result:?}");
            publish(&app, SetupStatus::Failed, None);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn progress_extends_the_setup_notification_without_changing_terminal_events() {
        let downloading = setup_event(
            SetupStatus::Installing,
            Some(InstallProgress::Downloading {
                downloaded: 20,
                total: Some(100),
            }),
        );
        assert_eq!(downloading.method, "computerUse/setup");
        assert!(downloading.id.is_none());
        assert_eq!(
            downloading.params,
            json!({
                "computerUseSetup": "installing",
                "computerUseProgress": { "phase": "downloading", "downloaded": 20, "total": 100 }
            })
        );
        assert_eq!(
            json!(InstallProgress::Downloading {
                downloaded: 5,
                total: None
            }),
            json!({ "phase": "downloading", "downloaded": 5 })
        );
        assert_eq!(
            setup_event(SetupStatus::Ready, None).params,
            json!({ "computerUseSetup": "ready" })
        );
        assert_eq!(
            setup_event(SetupStatus::Failed, None).params,
            json!({ "computerUseSetup": "failed" })
        );
    }
}

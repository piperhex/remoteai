use super::super::store::tests::Fixture;
use super::*;

#[test]
fn explicit_changes_are_exclusive_but_a_background_download_does_not_block_pausing() {
    let state = CliUpdateState::default();
    let _download = state.download.try_lock().unwrap();
    let selection = state.begin_selection().unwrap();
    assert!(matches!(
        state.begin_selection(),
        Err(GuiError::UpdateInProgress)
    ));
    drop(selection);
    assert!(state.begin_selection().is_ok());
}

#[cfg(windows)]
fn isolated_app(home: &Path) -> tauri::App {
    let mut context = tauri::test::mock_context(tauri::test::noop_assets());
    context.config_mut().app.windows.clear();
    tauri::Builder::default()
        .any_thread()
        .manage(tauri::path::AppDataDirectory(home.to_path_buf()))
        .manage(CliUpdateState::default())
        .manage(crate::codex_gui::GuiState::default())
        .manage(crate::codex_gui::web::WebEventState::default())
        .build(context)
        .unwrap()
}

#[cfg(windows)]
#[tokio::test]
#[ignore = "starts two trusted local app-server versions from CODEX_CLI_MANAGED_ROOT with an isolated home"]
async fn running_cli_survives_a_failed_switch_and_reconnects_on_pin_and_resume() {
    use crate::codex_gui::{client::Client, conversation_tools, releases, GuiState};
    use std::sync::Arc;

    let home = tempfile::tempdir().unwrap();
    let app = isolated_app(home.path());
    let handle = app.handle();
    let directory = root(handle).unwrap();
    assert_eq!(directory, home.path().join("codex-cli"));
    std::fs::create_dir_all(&directory).unwrap();
    let fixture = Fixture(directory);
    let [latest, previous] = history::tests::stage_trusted_pair(&fixture);
    let state = handle.state::<GuiState>();
    let binary = releases::executable(handle).unwrap();
    let start_home = home.path().join("engine");
    std::fs::create_dir_all(&start_home).unwrap();
    let original = Client::start(handle.clone(), binary, start_home, home.path().to_owned())
        .await
        .unwrap();
    *state.client.lock().await = Some(original.clone());
    set_policy(handle, UpdatePolicy::Paused).await.unwrap();
    let pin = |version: &str| UpdatePolicy::Pinned {
        version: version.into(),
    };
    fixture.package("0.0.1"); // Complete layout with an invalid executable.
    let failed = set_policy(handle, pin("0.0.1")).await;
    let unchanged = status(handle).unwrap();
    let survived = original.ready_for_update().await;
    let switched = set_policy(handle, pin(&previous)).await;
    let pinned = state.client.lock().await.as_ref().unwrap().clone();
    let ready = pinned.ready_for_update().await;
    set_policy(handle, UpdatePolicy::Automatic).await.unwrap();
    let resumed = automatic::apply_ready(handle).await;
    let final_client = state.client.lock().await.take().unwrap();
    let connected = final_client.ready_for_update().await;
    final_client.stop().await;
    conversation_tools::shutdown(handle);

    assert!(matches!(failed, Err(GuiError::Startup)));
    assert_eq!(unchanged.policy, UpdatePolicy::Paused);
    assert_eq!(unchanged.version.as_ref(), Some(&latest));
    assert!(survived.unwrap());
    assert_eq!(switched.unwrap().policy, pin(&previous));
    assert!(!Arc::ptr_eq(&original, &pinned) && ready.unwrap());
    resumed.unwrap();
    assert!(!Arc::ptr_eq(&pinned, &final_client) && connected.unwrap());
    assert_eq!(status(handle).unwrap().version, Some(latest));
}

#[cfg(windows)]
#[tokio::test]
async fn host_commands_protect_active_work_and_resume_only_after_the_pin_is_removed() {
    let home = tempfile::tempdir().unwrap();
    let app = isolated_app(home.path());
    let handle = app.handle();
    let directory = root(handle).unwrap();
    assert_eq!(directory, home.path().join("codex-cli"));
    let fixture = Fixture(directory);
    for version in ["0.153.0", "0.154.0", "0.155.0"] {
        fixture.package(version);
    }
    fixture.remember("0.154.0");
    let initial = super::super::codex_gui_cli_status(handle.clone())
        .await
        .unwrap();
    assert_eq!(initial.version.as_deref(), Some("0.154.0"));
    let state = handle.state::<crate::codex_gui::GuiState>();
    let active = state.activity.read().await;
    let paused = codex_gui_cli_set_policy(handle.clone(), UpdatePolicy::Paused)
        .await
        .unwrap();
    assert_eq!(paused.policy, UpdatePolicy::Paused);
    fixture.remember("0.155.0");
    let pin = UpdatePolicy::Pinned {
        version: "0.153.0".into(),
    };
    let busy = codex_gui_cli_set_policy(handle.clone(), pin.clone())
        .await
        .err();
    assert_eq!(busy, Some(GuiError::VersionBusy.to_string()));
    assert_eq!(status(handle).unwrap().policy, UpdatePolicy::Paused);
    drop(active);
    automatic::apply_ready(handle).await.unwrap();
    assert_eq!(status(handle).unwrap().version, initial.version);
    let pinned = codex_gui_cli_set_policy(handle.clone(), pin).await.unwrap();
    assert_eq!(pinned.version.as_deref(), Some("0.153.0"));
    assert!(pinned.release.is_none());
    let rejected = super::super::codex_gui_cli_install(handle.clone(), "0.155.0".into())
        .await
        .err();
    assert_eq!(rejected, Some(GuiError::VersionPinned.to_string()));
    assert_eq!(store::activate(&fixture.0).unwrap().version, pinned.version);
    codex_gui_cli_set_policy(handle.clone(), UpdatePolicy::Automatic)
        .await
        .unwrap();
    automatic::apply_ready(handle).await.unwrap();
    assert_eq!(status(handle).unwrap().version.as_deref(), Some("0.155.0"));
}

#[test]
fn pausing_skips_queued_preparations_but_allows_a_manual_upgrade_without_resuming() {
    let fixture = Fixture::new();
    fixture.package("0.99.0");
    fixture.remember("0.99.0");
    store::activate(&fixture.0).unwrap();
    fixture.remember("0.100.0");
    store::set_policy(&fixture.0, UpdatePolicy::Paused).unwrap();
    let metadata = Mutex::new(());
    let result = prepare_latest(&fixture.0, &metadata, false, |_| panic!("paused")).unwrap();
    assert!(!result.ready);
    prepare_latest(&fixture.0, &metadata, true, |candidate| {
        fixture.package(&candidate.version);
        Ok(())
    })
    .unwrap();
    let after = store::status(&fixture.0).unwrap();
    assert_eq!(after.version.as_deref(), Some("0.100.0"));
    assert_eq!(after.policy, UpdatePolicy::Paused);
}

#[test]
fn a_pin_during_a_download_prevents_late_manual_and_silent_updates() {
    let fixture = Fixture::new();
    fixture.package("0.99.0");
    fixture.remember("0.100.0");
    let metadata = Mutex::new(());
    let result = prepare_latest(&fixture.0, &metadata, true, |candidate| {
        store::set_policy(
            &fixture.0,
            UpdatePolicy::Pinned {
                version: "0.99.0".into(),
            },
        )?;
        fixture.package(&candidate.version);
        Ok(())
    });
    assert!(matches!(result, Err(GuiError::VersionPinned)));
    let silent = prepare_latest(&fixture.0, &metadata, false, |_| panic!("pinned"));
    assert!(matches!(silent, Err(GuiError::VersionPinned)));
    assert_eq!(
        store::activate(&fixture.0).unwrap().version.as_deref(),
        Some("0.99.0")
    );
}

#[test]
fn newer_release_discovered_during_download_wins_manual_activation() {
    let fixture = Fixture::new();
    fixture.remember("0.100.0");
    let metadata = Mutex::new(());
    let mut downloads = Vec::new();
    let result = prepare_latest(&fixture.0, &metadata, true, |candidate| {
        let _guard = metadata
            .try_lock()
            .expect("network work must not hold metadata locks");
        downloads.push(candidate.version.clone());
        if candidate.version == "0.100.0" {
            fixture.remember("0.101.0");
        }
        fixture.package(&candidate.version);
        assert!(store::installed(&fixture.0)?.version.is_none());
        Ok(())
    })
    .unwrap();
    assert_eq!(downloads, ["0.100.0", "0.101.0"]);
    assert_eq!(result.version, "0.101.0");
    assert!(result.ready);
    assert_eq!(
        store::installed(&fixture.0).unwrap().version.as_deref(),
        Some("0.101.0")
    );
}

#[test]
fn failed_obsolete_download_is_skipped_and_background_download_does_not_activate() {
    let fixture = Fixture::new();
    fixture.remember("0.100.0");
    let result = prepare_latest(&fixture.0, &Mutex::new(()), false, |candidate| {
        if candidate.version == "0.100.0" {
            fixture.remember("0.101.0");
            return Err(GuiError::Release);
        }
        fixture.package(&candidate.version);
        Ok(())
    })
    .unwrap();
    assert_eq!(result.version, "0.101.0");
    assert!(store::installed(&fixture.0).unwrap().version.is_none());
}

#[test]
fn cached_candidate_is_reused_and_failed_new_download_never_activates_old_package() {
    let fixture = Fixture::new();
    fixture.remember("0.100.0");
    fixture.package("0.100.0");
    prepare_latest(&fixture.0, &Mutex::new(()), false, |_| {
        panic!("must reuse download")
    })
    .unwrap();
    fixture.remember("0.101.0");
    assert!(prepare_latest(&fixture.0, &Mutex::new(()), true, |_| Err(
        GuiError::Integrity
    ))
    .is_err());
    assert!(store::installed(&fixture.0).unwrap().version.is_none());
}

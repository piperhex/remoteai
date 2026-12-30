//! Exercise the Windows pipes with a local peer. No test launches UAC or modifies a real service.
use super::*;
use crate::computer_use::administrator::{
    broker::wait_for_gui, lease, native::Process, prepare_with,
};
use crate::computer_use::VERSION;
use std::time::Duration;
use tokio::net::windows::named_pipe::NamedPipeClient;

fn fixture() -> (tempfile::TempDir, Bootstrap) {
    let root = tempfile::tempdir().unwrap();
    let home = root.path().join("gui");
    std::fs::create_dir(&home).unwrap();
    let record = state::Record {
        home,
        enabled: true,
        administrator: true,
        generation: Uuid::new_v4().to_string(),
        version: VERSION.into(),
    };
    state::save(root.path(), &record).unwrap();
    let request = Bootstrap::new(root.path(), state::home_id(&record.home), record.generation);
    (root, request)
}

async fn pair() -> (NamedPipeServer, NamedPipeClient) {
    let id = Uuid::new_v4();
    let server = pipe::server(id, true).unwrap();
    let (accepted, connected) =
        tokio::join!(server.connect(), pipe::connect(id, std::process::id()));
    accepted.unwrap();
    (server, connected.unwrap())
}

async fn reservation(request: &Bootstrap) -> (Reservation, NamedPipeClient) {
    let (bootstrap, peer) = pair().await;
    let process = Process::open(std::process::id()).unwrap();
    let helper = Helper { process, bootstrap };
    (
        Reservation {
            request: request.clone(),
            helper,
        },
        peer,
    )
}

#[test]
fn startup_requires_an_existing_enabled_and_explicitly_opted_in_gui_home() {
    let (root, request) = fixture();
    let read = || opted_in(root.path(), &request.home_id).unwrap();
    let mut record = read().unwrap();
    for (enabled, administrator) in [(false, false), (false, true), (true, false)] {
        record.enabled = enabled;
        record.administrator = administrator;
        state::save(root.path(), &record).unwrap();
        assert!(read().is_none());
        assert!(request.validate(root.path()).is_err());
    }
    record.administrator = true;
    state::save(root.path(), &record).unwrap();
    std::fs::remove_dir(&record.home).unwrap();
    assert!(read().is_none());
    assert!(
        opted_in(root.path(), &state::home_id(&root.path().join("other")))
            .unwrap()
            .is_none()
    );
}

#[tokio::test]
async fn early_gui_waits_for_one_consent_but_not_for_the_service_to_finish() {
    let (_root, request) = fixture();
    let (pending, sender) = Pending::new(request.home_id.clone());
    let mut gui = std::pin::pin!(pending.take(&request, Trigger::Gui));
    assert!(futures_util::poll!(&mut gui).is_pending());
    let (approval, mut broker) = reservation(&request).await;
    let (completion, mut update) = pair().await;
    let mut service = std::pin::pin!(publish(
        sender,
        &request.home_id,
        Ok((approval, completion))
    ));
    assert!(futures_util::poll!(&mut service).is_pending());
    let _helper = gui.await.unwrap().expect("must reuse the approved helper");
    wait_for_gui(&mut broker, || true).await.unwrap();
    assert!(futures_util::poll!(&mut service).is_pending());
    update.write_u8(1).await.unwrap();
    service.await.unwrap();
}

#[tokio::test]
async fn delayed_local_entry_reuses_one_grant_even_if_the_service_update_failed() {
    let (root, request) = fixture();
    let (pending, sender) = Pending::new(request.home_id.clone());
    let (approval, mut broker) = reservation(&request).await;
    let (completion, mut update) = pair().await;
    update.write_u8(0).await.unwrap();
    let result = publish(sender, &request.home_id, Ok((approval, completion))).await;
    assert!(matches!(result, Err(ServiceError::Setup)));
    let other = Bootstrap::new(root.path(), "other".into(), request.generation.clone());
    assert!(pending.take(&other, Trigger::Gui).await.unwrap().is_none());
    assert!(lease::read(root.path(), &request.home_id)
        .unwrap()
        .is_none());
    assert!(futures_util::poll!(std::pin::pin!(broker.read_u8())).is_pending());
    let _helper = pending.take(&request, Trigger::Gui).await.unwrap().unwrap();
    wait_for_gui(&mut broker, || request.validate(root.path()).is_ok())
        .await
        .unwrap();
    assert!(pending
        .take(&request, Trigger::Gui)
        .await
        .unwrap()
        .is_none());
}

#[tokio::test]
async fn a_pending_helper_stops_on_revocation_without_waiting_for_gui_entry() {
    let (root, request) = fixture();
    let (_owner, mut broker) = pair().await;
    let mut waiting = std::pin::pin!(wait_for_gui(&mut broker, || request
        .validate(root.path())
        .is_ok()));
    assert!(futures_util::poll!(&mut waiting).is_pending());
    let mut record = opted_in(root.path(), &request.home_id).unwrap().unwrap();
    record.administrator = false;
    state::save(root.path(), &record).unwrap();
    let result = tokio::time::timeout(Duration::from_secs(2), waiting)
        .await
        .unwrap();
    assert!(matches!(result, Err(ComputerError::Disabled)));
}

#[tokio::test]
async fn disconnected_owners_invalid_signals_and_late_activation_cannot_start_a_grant() {
    let (owner, mut broker) = pair().await;
    drop(owner);
    assert!(matches!(
        wait_for_gui(&mut broker, || true).await,
        Err(ComputerError::Administrator)
    ));
    let (mut owner, mut broker) = pair().await;
    owner.write_u8(0).await.unwrap();
    assert!(matches!(
        wait_for_gui(&mut broker, || true).await,
        Err(ComputerError::Administrator)
    ));
    owner.write_u8(ACTIVATE).await.unwrap();
    assert!(matches!(
        wait_for_gui(&mut broker, || false).await,
        Err(ComputerError::Disabled)
    ));
}

#[tokio::test]
async fn the_update_channel_reports_a_rejected_version_without_requiring_a_gui_lease() {
    let completion = Uuid::new_v4();
    let server = pipe::server(completion, true).unwrap();
    // This cannot pass the elevated updater's version check, even on an administrator test runner.
    let update = Update {
        version: "invalid".into(),
        completion,
        driver_generation: Uuid::new_v4(),
    };
    let receive = async {
        server.connect().await.unwrap();
        wait_for_update(server).await
    };
    let (sent, result) = tokio::join!(refresh(update, std::process::id()), receive);
    sent.unwrap();
    assert!(matches!(result, Err(ServiceError::Setup)));
}

#[tokio::test]
async fn declined_consent_covers_both_tasks_and_reconnects_but_allows_an_explicit_retry() {
    let (root, request) = fixture();
    let (pending, sender) = Pending::new(request.home_id.clone());
    let result = publish(sender, &request.home_id, Err(ComputerError::Administrator)).await;
    assert!(matches!(result, Err(ServiceError::Denied)));
    let home = root.path().join("gui");
    for _ in 0..2 {
        prepare_with(root.path(), &home, &ATTEMPTED, || panic!("duplicate UAC")).unwrap();
    }
    assert!(pending
        .take(&request, Trigger::Manual)
        .await
        .unwrap()
        .is_none());
    assert!(ATTEMPTED.lock().unwrap().remove(&request.home_id));
}

#[tokio::test]
async fn a_gui_or_manual_call_already_waiting_for_a_declined_prompt_cannot_prompt_again() {
    let (_root, request) = fixture();
    for trigger in [Trigger::Gui, Trigger::Manual] {
        let (pending, sender) = Pending::new(request.home_id.clone());
        let mut waiting = std::pin::pin!(pending.take(&request, trigger));
        assert!(futures_util::poll!(&mut waiting).is_pending());
        assert!(sender.send(Err(ComputerError::Administrator)).is_ok());
        assert!(matches!(waiting.await, Err(ComputerError::Administrator)));
    }
}

#[tokio::test]
async fn no_pending_update_leaves_the_original_computer_use_prompt_available() {
    let (_root, request) = fixture();
    for gui_first in [true, false] {
        let (pending, sender) = Pending::new(request.home_id.clone());
        let mut waiting = std::pin::pin!(pending.take(&request, Trigger::Gui));
        if gui_first {
            assert!(futures_util::poll!(&mut waiting).is_pending());
        }
        drop(sender);
        assert!(waiting.await.unwrap().is_none());
    }
}

#[tokio::test]
async fn a_combined_prompt_covers_only_the_preselected_automatic_driver_upgrade() {
    let (root, mut request) = fixture();
    let next = Uuid::new_v4();
    request.update = Some(Update {
        version: "1.0.0".into(),
        completion: Uuid::new_v4(),
        driver_generation: next,
    });
    let (pending, sender) = Pending::new(request.home_id.clone());
    let (approval, mut broker) = reservation(&request).await;
    assert!(sender.send(Ok(approval)).is_ok());
    let mut record = opted_in(root.path(), &request.home_id).unwrap().unwrap();
    record.generation = next.to_string();
    state::save(root.path(), &record).unwrap();
    let upgraded = Bootstrap::new(
        root.path(),
        request.home_id.clone(),
        record.generation.clone(),
    );
    let _helper = pending
        .take(&upgraded, Trigger::Gui)
        .await
        .unwrap()
        .unwrap();
    wait_for_gui(&mut broker, || request.validate(root.path()).is_ok())
        .await
        .unwrap();
    assert_eq!(request.validate(root.path()).unwrap(), record.generation);
    record.generation = Uuid::new_v4().to_string();
    state::save(root.path(), &record).unwrap();
    assert!(request.validate(root.path()).is_err());
}

#[tokio::test]
async fn reinstalled_or_revoked_homes_cannot_activate_an_old_approval() {
    let (root, request) = fixture();
    let mut record = opted_in(root.path(), &request.home_id).unwrap().unwrap();
    record.generation = Uuid::new_v4().to_string();
    state::save(root.path(), &record).unwrap();
    let new = Bootstrap::new(root.path(), request.home_id.clone(), record.generation);
    assert!(request.validate(root.path()).is_err());
    for trigger in [Trigger::Gui, Trigger::Manual] {
        let (pending, sender) = Pending::new(request.home_id.clone());
        let (approval, mut broker) = reservation(&request).await;
        assert!(sender.send(Ok(approval)).is_ok());
        let manual = matches!(trigger, Trigger::Manual);
        let result = pending.take(&new, trigger).await;
        if manual {
            assert!(
                result.unwrap().is_none(),
                "explicit opt-in needs fresh consent"
            );
        } else {
            assert!(matches!(result, Err(ComputerError::Disabled)));
        }
        assert!(broker.read_u8().await.is_err());
    }
}

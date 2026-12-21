use super::*;
use crate::codex_gui::releases::store::{self, tests::Fixture};

fn snapshot_at(root: &std::path::Path) -> CliStatus {
    store::status(root).unwrap()
}

fn installed_fixture() -> Fixture {
    let fixture = Fixture::new();
    fixture.remember("0.99.0");
    fixture.package("0.99.0");
    store::activate(&fixture.0).unwrap();
    fixture
}

#[test]
fn completed_download_is_eligible_in_the_same_cycle() {
    assert_eq!(CHECK_INTERVAL, Duration::from_secs(1800));
    let fixture = installed_fixture();
    fixture.remember("0.100.0");
    assert!(eligible_version(&snapshot_at(&fixture.0)).is_none());
    fixture.package("0.100.0");
    let ready = snapshot_at(&fixture.0);
    let expected = eligible_version(&ready).unwrap();
    assert_eq!(expected, "0.100.0");
    assert!(Activation::Automatic.commit(&fixture.0, expected).unwrap());
    assert_eq!(snapshot_at(&fixture.0).version.as_deref(), Some(expected));
    assert!(eligible_version(&snapshot_at(&fixture.0)).is_none());
}

#[test]
fn cached_download_can_still_be_applied_on_offline_restart() {
    let fixture = installed_fixture();
    fixture.remember("0.100.0");
    fixture.package("0.100.0");
    assert_eq!(eligible_version(&snapshot_at(&fixture.0)), Some("0.100.0"));
    assert_eq!(
        store::installed(&fixture.0).unwrap().version.as_deref(),
        Some("0.99.0")
    );
    assert_eq!(
        store::activate(&fixture.0).unwrap().version.as_deref(),
        Some("0.100.0")
    );
}

#[test]
fn background_download_does_not_opt_into_first_installation() {
    let fixture = Fixture::new();
    fixture.remember("0.100.0");
    fixture.package("0.100.0");
    assert!(eligible_version(&snapshot_at(&fixture.0)).is_none());
}

#[test]
fn later_cycle_activates_only_the_same_complete_candidate() {
    let fixture = installed_fixture();
    fixture.remember("0.100.0");
    assert!(!Activation::Automatic.commit(&fixture.0, "0.100.0").unwrap());
    fixture.package("0.100.0");
    let earlier = snapshot_at(&fixture.0);
    fixture.remember("0.101.0");
    let expected = eligible_version(&earlier).unwrap();
    assert!(!Activation::Automatic.commit(&fixture.0, expected).unwrap());
    assert_eq!(
        store::installed(&fixture.0).unwrap().version.as_deref(),
        Some("0.99.0")
    );
    fixture.package("0.101.0");
    assert!(Activation::Automatic.commit(&fixture.0, "0.101.0").unwrap());
    assert_eq!(snapshot_at(&fixture.0).version.as_deref(), Some("0.101.0"));
}

#[test]
fn pause_between_handshake_and_commit_also_blocks_offline_restart_until_resumed() {
    let fixture = installed_fixture();
    fixture.remember("0.100.0");
    fixture.package("0.100.0");
    assert!(Activation::Automatic
        .candidate(&fixture.0, "0.100.0")
        .unwrap());
    store::set_policy(&fixture.0, UpdatePolicy::Paused).unwrap();
    assert!(eligible_version(&snapshot_at(&fixture.0)).is_none());
    assert!(!Activation::Automatic.commit(&fixture.0, "0.100.0").unwrap());
    assert_eq!(
        store::activate(&fixture.0).unwrap().version.as_deref(),
        Some("0.99.0")
    );
    store::set_policy(&fixture.0, UpdatePolicy::Automatic).unwrap();
    assert_eq!(eligible_version(&snapshot_at(&fixture.0)), Some("0.100.0"));
    assert!(Activation::Automatic.commit(&fixture.0, "0.100.0").unwrap());
}

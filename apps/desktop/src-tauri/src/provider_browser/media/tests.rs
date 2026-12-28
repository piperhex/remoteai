use super::*;

#[test]
fn only_browser_tabs_participate_in_tray_suspension() {
    let id = uuid::Uuid::new_v4();
    assert!(is_tab(&format!("provider-browser-{id}")));
    assert!(is_tab(&format!("conversation-browser-{id}")));
    assert!(!is_tab(&format!("browser-tabs-{id}")));
    assert!(!is_tab(&format!("provider-browser-overlay-{id}")));
    assert!(!is_tab("main"));
}

#[test]
fn overlapping_dismissals_balance_one_native_suspension() {
    let mut resources = ResourceTable::default();
    let mut calls = Vec::new();
    for (browser, tray) in [
        (false, false),
        (true, false),
        (true, true),
        (true, true),
        (false, true),
        (true, true),
        (true, false),
        (false, false),
    ] {
        transition(
            &mut resources,
            |state| *state = Suspension { browser, tray },
            |blocked| {
                calls.push(blocked);
                Ok(())
            },
        )
        .unwrap();
    }
    assert_eq!(calls, [true, false]);
    assert_eq!(resources.names().count(), 1);
}

#[test]
fn failed_dispatch_does_not_mark_the_view_suspended() {
    let mut resources = ResourceTable::default();
    let result = transition(
        &mut resources,
        |state| state.browser = true,
        |_| Err(tauri::Error::BadResourceId(0)),
    );
    assert!(result.is_err());
    assert!(current_state(&resources).is_none());
}

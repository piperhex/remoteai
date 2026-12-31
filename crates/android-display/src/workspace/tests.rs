use super::*;

fn sample() -> (WorkspaceManager, [Uuid; 3]) {
    let ids = [Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4()];
    let mut manager = WorkspaceManager::default();
    sync(&mut manager, &ids, &ids);
    (manager, ids)
}

fn sync(manager: &mut WorkspaceManager, ids: &[Uuid], live: &[Uuid]) {
    manager
        .apply(
            MAIN,
            Action::Sync {
                catalog: Catalog {
                    ids: ids.to_vec(),
                    live: live.to_vec(),
                    selected: None,
                    replace: None,
                    replacements: Vec::new(),
                    launches: Vec::new(),
                },
            },
            None,
        )
        .unwrap();
}

fn reserve(
    manager: &mut WorkspaceManager,
    id: Uuid,
    target: &str,
    index: Option<usize>,
) -> Transfer {
    let source = manager.owner(id).unwrap().id.clone();
    manager
        .apply(
            &source,
            Action::Move {
                id,
                target: target.to_owned(),
                index,
                all: false,
            },
            None,
        )
        .unwrap();
    manager.pending.clone().unwrap()
}

fn commit(manager: &mut WorkspaceManager) -> Transfer {
    let plan = manager.pending.clone().unwrap();
    let binding = Uuid::new_v4();
    let token = plan.token;
    manager
        .apply(
            &plan.target,
            Action::Bind {
                id: plan.active,
                binding,
            },
            None,
        )
        .unwrap();
    assert!(!manager.controls(&plan.target, plan.active, binding));
    assert_eq!(manager.viewer(&plan.target), Some((plan.active, binding)));
    manager
        .apply(&plan.target, Action::Frame { token, binding }, None)
        .unwrap();
    assert!(manager.controls(&plan.target, plan.active, binding));
    assert_eq!(manager.viewer(&plan.target), Some((plan.active, binding)));
    assert_eq!(manager.owner(plan.active).unwrap().id, plan.target);
    assert!(manager.pending.is_none());
    plan
}

fn drag(id: Uuid, token: Uuid, drop: bool) -> Action {
    Action::Drag {
        id,
        token,
        point: Point {
            x: 220.,
            y: 5.,
            scale: 1.25,
            mouse: true,
            grab: Grab::default(),
            slot: None,
        },
        drop,
    }
}

#[test]
fn a_popup_can_add_a_tab_and_preserve_its_selection_through_a_device_reconnect() {
    let (mut manager, [a, b, c]) = sample();
    let target = reserve(&mut manager, b, NEW, None).target;
    commit(&mut manager);
    let d = Uuid::new_v4();
    let next = [Uuid::new_v4(), Uuid::new_v4()];
    let catalog = |ids: Vec<Uuid>, replacements, launches| Action::Sync {
        catalog: Catalog {
            live: ids.clone(),
            ids,
            selected: None,
            replace: None,
            replacements,
            launches,
        },
    };
    let launch = catalog(
        vec![a, b, c, d],
        vec![],
        vec![(a, target.clone()), (d, target.clone())],
    );
    manager.apply(MAIN, launch, None).unwrap();
    assert_eq!(manager.view(MAIN).unwrap().tabs, [a, c]);
    assert_eq!(manager.view(&target).unwrap().tabs, [b, d]);
    manager
        .apply(&target, Action::Select { id: d }, None)
        .unwrap();
    let recovered = catalog(
        vec![a, c, next[0], next[1]],
        vec![(d, next[1]), (b, next[0])],
        vec![],
    );
    manager.apply(MAIN, recovered, None).unwrap();
    assert_eq!(manager.view(&target).unwrap().tabs, next);
    assert_eq!(manager.view(&target).unwrap().selected, Some(next[1]));
    assert_eq!(manager.view(MAIN).unwrap().selected, Some(a));
}

#[test]
fn first_frame_changes_ownership_exactly_once_and_rejects_old_input() {
    let (mut manager, [a, b, c]) = sample();
    let old = Uuid::new_v4();
    manager
        .apply(
            MAIN,
            Action::Bind {
                id: a,
                binding: old,
            },
            None,
        )
        .unwrap();
    assert!(manager.controls(MAIN, a, old));
    let plan = reserve(&mut manager, a, NEW, None);
    assert_eq!(manager.owner(a).unwrap().id, MAIN);
    assert!(!manager.controls(MAIN, a, old));
    let frame = || Action::Frame {
        token: plan.token,
        binding: old,
    };
    assert_eq!(
        manager.apply(&plan.target, frame(), None),
        Err(Error::Replaced)
    );
    assert_eq!(
        manager.apply(MAIN, drag(a, Uuid::new_v4(), false), None),
        Err(Error::Busy)
    );
    commit(&mut manager);
    assert_eq!(manager.view(MAIN).unwrap().tabs, [b, c]);
    assert_eq!(manager.view(MAIN).unwrap().selected, Some(b));
    assert_eq!(
        manager.apply(&plan.target, frame(), None),
        Err(Error::Replaced)
    );
    assert!(!manager.controls(MAIN, a, old));
    assert!(manager
        .apply(
            MAIN,
            Action::Bind {
                id: a,
                binding: old
            },
            None
        )
        .is_err());
}

#[test]
fn drag_and_transfer_cancel_never_duplicate_a_display() {
    let (mut m, [a, b, c]) = sample();
    let token = Uuid::new_v4();
    m.apply(MAIN, drag(a, token, false), None).unwrap();
    assert_eq!(m.windows.len(), 2);
    let other = Uuid::new_v4();
    assert_eq!(m.apply(MAIN, drag(a, other, false), None), Err(Error::Busy));
    assert_eq!(
        m.apply(MAIN, Action::Cancel { token: other }, None),
        Err(Error::Replaced)
    );
    m.apply(MAIN, Action::Cancel { token }, None).unwrap();
    let at = Hit {
        target: MAIN.into(),
        index: 3,
        x: 210,
        grab: 0,
    };
    m.apply(MAIN, drag(a, other, true), Some(at)).unwrap();
    assert_eq!(m.windows[0].tabs, [b, c, a]);
    let plan = reserve(&mut m, a, NEW, None);
    m.apply(&plan.target, Action::Cancel { token: plan.token }, None)
        .unwrap();
    assert_eq!(m.windows[0].tabs, [b, c, a]);
    assert_eq!(m.windows.len(), 1);
    assert_eq!(m.windows[0].selected, Some(a));
}

#[test]
fn multiple_windows_merge_move_all_and_last_tab_returns_to_empty_main() {
    let (mut m, [a, b, c]) = sample();
    let first = reserve(&mut m, a, NEW, None).target;
    commit(&mut m);
    let second = reserve(&mut m, b, NEW, None).target;
    commit(&mut m);
    reserve(&mut m, a, &second, Some(0));
    commit(&mut m);
    assert!(m.view(&first).is_err());
    reserve(&mut m, c, &second, None);
    commit(&mut m);
    assert_eq!(m.view(&second).unwrap().tabs, [a, b, c]);
    assert!(m.view(MAIN).unwrap().tabs.is_empty());
    m.apply(
        &second,
        Action::Move {
            id: c,
            target: MAIN.into(),
            index: None,
            all: true,
        },
        None,
    )
    .unwrap();
    commit(&mut m);
    assert_eq!(m.windows.len(), 1);
    assert_eq!(m.windows[0].tabs, [a, b, c]);
    assert_eq!(m.windows[0].selected, Some(c));
}

#[test]
fn lost_target_disconnect_and_lost_source_recover() {
    let (mut m, ids @ [a, b, c]) = sample();
    let target = reserve(&mut m, a, NEW, None).target;
    m.apply(&target, Action::Lost, None).unwrap();
    assert!(m.pending.is_none());
    assert_eq!(m.windows[0].tabs, ids);
    reserve(&mut m, a, NEW, None);
    sync(&mut m, &ids, &[b, c]);
    assert!(m.pending.is_none());
    assert_eq!(m.windows.len(), 1);
    let source = reserve(&mut m, b, NEW, None).target;
    commit(&mut m);
    reserve(&mut m, b, NEW, None);
    m.apply(&source, Action::Lost, None).unwrap();
    assert_eq!(m.windows.len(), 1);
    assert_eq!(m.windows[0].tabs, [a, c, b]);
    assert!(m.pending.is_none());
}

#[test]
fn repeated_transfers_do_not_accumulate_windows_or_renderers() {
    let (mut m, ids @ [a, _, _]) = sample();
    for _ in 0..100 {
        reserve(&mut m, a, NEW, None);
        commit(&mut m);
        sync(&mut m, &ids, &ids);
        reserve(&mut m, a, MAIN, Some(0));
        commit(&mut m);
        assert_eq!(m.windows.len(), 1);
        assert_eq!(m.renderers.len(), 1);
        assert_eq!(m.windows[0].tabs, ids);
    }
}

#[test]
fn negative_origin_mixed_dpi_and_scrolled_tab_centers() {
    let point = Point {
        x: -1500.,
        y: -250.,
        scale: 1.25,
        mouse: true,
        grab: Grab::default(),
        slot: None,
    };
    let cursor = point.physical((100, 60)).unwrap();
    assert_eq!(cursor, (-1775, -253));
    let area = Dock {
        window: "next".into(),
        left: 20.,
        top: 10.,
        width: 240.,
        height: 40.,
        scale: 2.,
        centers: vec![-35., 40., 120., 200.],
    };
    assert_eq!(
        area.hit((-1920, -316), cursor, false, &point),
        Some(Hit {
            target: "next".into(),
            index: 2,
            x: 53,
            grab: 0,
        })
    );
    let left = area
        .hit((-1920, -316), (-1860, -270), false, &point)
        .unwrap();
    assert_eq!((left.index, left.x), (1, 10));
    let right = area
        .hit((-1920, -316), (-1410, -270), false, &point)
        .unwrap();
    assert_eq!((right.index, right.x), (4, 235));
    let captured = Point {
        grab: Grab { x: 45., y: 12. },
        slot: Some(3),
        ..point
    };
    let hit = |source| area.hit((-1920, -316), cursor, source, &captured).unwrap();
    assert_eq!(hit(true).index, 3);
    assert_eq!((hit(false).index, hit(false).grab), (1, 45));
    assert!(area.hit((0, 0), cursor, false, &point).is_none());
    assert!(Point { scale: 0., ..point }.physical((0, 0)).is_err());
}

#[test]
fn restore_slots_does_not_resort_running_tabs_or_move_detached_sessions() {
    let (mut m, [a, b, c]) = sample();
    sync(&mut m, &[b], &[b]);
    sync(&mut m, &[c, b], &[c, b]);
    sync(&mut m, &[a, c, b], &[a, b, c]);
    assert_eq!(m.windows[0].tabs, [a, c, b]);
    let other = reserve(&mut m, a, NEW, None).target;
    commit(&mut m);
    sync(&mut m, &[a, b, c], &[a, b, c]);
    assert_eq!(m.windows[0].tabs, [c, b]);
    assert_eq!(m.view(&other).unwrap().tabs, [a]);
}

#[test]
fn losing_a_drop_target_cancels_the_drag_and_removes_the_preview() {
    let (mut m, [a, b, c]) = sample();
    let other = reserve(&mut m, c, NEW, None).target;
    commit(&mut m);
    let token = Uuid::new_v4();
    m.apply(MAIN, drag(a, token, false), None).unwrap();
    assert_eq!(m.windows.len(), 3);
    let hit = Hit {
        target: other.clone(),
        index: 0,
        x: 5,
        grab: 0,
    };
    m.apply(MAIN, drag(a, token, false), Some(hit)).unwrap();
    m.apply(&other, Action::Lost, None).unwrap();
    assert_eq!(m.windows.len(), 1);
    assert_eq!(m.windows[0].tabs, [a, b, c]);
    assert!(m.drag.is_none() && m.pending.is_none());
}

#[test]
fn catalog_removing_the_hovered_window_retires_the_drag_and_preview() {
    let (mut m, [a, b, c]) = sample();
    let other = reserve(&mut m, c, NEW, None).target;
    commit(&mut m);
    let token = Uuid::new_v4();
    m.apply(MAIN, drag(a, token, false), None).unwrap();
    let hit = Hit {
        target: other,
        index: 0,
        x: 55,
        grab: 0,
    };
    m.apply(MAIN, drag(a, token, false), Some(hit)).unwrap();
    sync(&mut m, &[a, b], &[a, b]);
    assert!(m.drag.is_none() && m.pending.is_none());
    assert_eq!(m.windows.len(), 1);
    assert_eq!(m.windows[0].tabs, [a, b]);
    assert_eq!(m.windows[0].selected, Some(a));
    assert_eq!(
        m.apply(MAIN, drag(a, token, true), None),
        Err(Error::Replaced)
    );
    assert_eq!(m.windows.len(), 1);
}

#[test]
fn old_mouse_up_cannot_split_again_after_fast_new_gestures() {
    let (mut m, [a, b, _]) = sample();
    let mut previous = Uuid::nil();
    for _ in 0..100 {
        let token = Uuid::new_v4();
        m.apply(MAIN, drag(a, token, false), None).unwrap();
        m.apply(MAIN, Action::Cancel { token }, None).unwrap();
        if !previous.is_nil() {
            assert_eq!(
                m.apply(MAIN, drag(a, previous, true), None),
                Err(Error::Replaced)
            );
        }
        previous = token;
        assert_eq!(m.windows.len(), 1);
    }
    assert_eq!(m.retired.len(), RECENT_DRAGS);
    assert_eq!(m.owner(b).unwrap().id, MAIN);
}

use super::*;

fn link_dir(target: &Path, link: &Path) {
    #[cfg(windows)]
    junction::create(target, link).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(target, link).unwrap();
}

#[test]
fn copy_and_cleanup_preserve_external_link_targets_and_reject_replaced_history() {
    let temp = tempfile::tempdir().unwrap();
    let base = plain(&temp.path().canonicalize().unwrap());
    let registry = Registry::in_directory(&base);
    let _guard = registry.guard().unwrap();
    let mut state = registry.location().unwrap();
    let old = state.current.clone();
    let external = base.join("external");
    let next = base.join("next");
    for path in [&old, &external, &next] {
        fs::create_dir(path).unwrap();
    }
    fs::write(external.join("keep"), "outside").unwrap();
    link_dir(&external, &old.join("linked"));
    assert_eq!(plain(&fs::read_link(old.join("linked")).unwrap()), external);
    let id = Uuid::new_v4();
    registry
        .install(
            &mut state,
            &Request {
                id,
                target: next.clone(),
                copy: true,
            },
        )
        .unwrap();
    registry.save(&state).unwrap();
    drop(_guard);
    assert_eq!(
        plain(&fs::read_link(next.join("linked")).unwrap()),
        external
    );

    fs::rename(&old, base.join("saved")).unwrap();
    link_dir(&external, &old);
    assert!(registry.clean(id).is_err());
    #[cfg(windows)]
    fs::remove_dir(&old).unwrap();
    #[cfg(unix)]
    fs::remove_file(&old).unwrap();
    fs::rename(base.join("saved"), &old).unwrap();
    registry.clean(id).unwrap();
    assert!(!old.exists());
    assert_eq!(
        fs::read_to_string(external.join("keep")).unwrap(),
        "outside"
    );
}

#[test]
fn a_marker_collision_keeps_existing_user_files_and_active_location() {
    let temp = tempfile::tempdir().unwrap();
    let base = plain(&temp.path().canonicalize().unwrap());
    let registry = Registry::in_directory(&base);
    let _guard = registry.guard().unwrap();
    let mut state = registry.location().unwrap();
    fs::create_dir(&state.current).unwrap();
    let old_marker = state.current.join(history::MARKER);
    fs::write(&old_marker, "existing file").unwrap();
    let next = base.join("next");
    fs::create_dir(&next).unwrap();
    let job = Request {
        id: Uuid::new_v4(),
        target: next.clone(),
        copy: true,
    };
    assert!(registry.install(&mut state, &job).is_err());
    assert_eq!(fs::read_to_string(old_marker).unwrap(), "existing file");
    assert!(fs::read_dir(next).unwrap().next().is_none());
    assert!(state.history.is_empty());
}

#[test]
fn device_id_survives_an_empty_home_migration_and_history_cleanup() {
    let temp = tempfile::tempdir().unwrap();
    let base = plain(&temp.path().canonicalize().unwrap());
    let registry = Registry::in_directory(&base);
    let previous = Uuid::new_v4();
    assert_eq!(registry.device_id(Some(previous)).unwrap(), previous);
    let mut state = registry.location().unwrap();
    let old = state.current.clone();
    let next = base.join("empty");
    fs::create_dir(&old).unwrap();
    fs::create_dir(&next).unwrap();
    fs::write(old.join("installation.json"), "legacy").unwrap();
    let job = Request {
        id: Uuid::new_v4(),
        target: next,
        copy: false,
    };
    registry.install(&mut state, &job).unwrap();
    registry.save(&state).unwrap();
    registry.clean(job.id).unwrap();
    assert!(!old.exists());
    let restarted = Registry::in_directory(&base);
    assert_eq!(restarted.device_id(None).unwrap(), previous);
    let other = Registry::in_directory(&base.join("other-user"));
    assert_ne!(other.device_id(None).unwrap(), previous);
}

#[test]
fn a_damaged_device_record_needs_a_known_id_and_io_errors_are_not_absence() {
    let temp = tempfile::tempdir().unwrap();
    let registry = Registry::in_directory(temp.path());
    let id = registry.device_id(None).unwrap();
    let path = registry.control.join("device-id.json");
    fs::write(&path, b"corrupt").unwrap();
    assert_eq!(
        registry.device_id(None).unwrap_err().kind(),
        io::ErrorKind::InvalidData
    );
    assert_eq!(fs::read(&path).unwrap(), b"corrupt");
    assert_eq!(registry.device_id(Some(id)).unwrap(), id);
    assert_eq!(registry.device_id(None).unwrap(), id);

    let original = registry.control.join("original");
    fs::rename(&path, &original).unwrap();
    fs::create_dir(&path).unwrap();
    assert!(registry.device_id(Some(Uuid::new_v4())).is_err());
    fs::remove_dir(&path).unwrap();
    fs::rename(original, path).unwrap();
    assert_eq!(registry.device_id(None).unwrap(), id);
}

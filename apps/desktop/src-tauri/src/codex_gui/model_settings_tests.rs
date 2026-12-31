use super::*;

pub(in crate::codex_gui) fn save_thread_settings(
    root: &Path,
    thread: &str,
    model: ModelSelection,
    access: Option<AccessMode>,
) {
    save_settings(root, Some(thread.to_owned()), model, access).unwrap();
}

pub(in crate::codex_gui) fn read_thread_access(
    root: &Path,
    thread: &str,
) -> Result<Option<AccessMode>> {
    Ok(read(root, Some(thread.to_owned()))?.access)
}

pub(in crate::codex_gui) fn corrupt_thread_settings(root: &Path, thread: &str) {
    fs::write(settings_path(root, Some(thread)).unwrap(), "{").unwrap();
}

fn save(
    root: &Path,
    id: Option<String>,
    selection: ModelSelection,
) -> Result<ModelSettingsSnapshot> {
    save_settings(root, id, selection, None)
}

#[test]
fn tool_access_survives_model_edits_and_never_overwrites_the_draft() {
    let dir = tempfile::tempdir().unwrap();
    let id = Some("child".to_owned());
    let model = selection("model", Effort::High);
    let full = Some(AccessMode::DangerFullAccess);
    save_settings(dir.path(), id.clone(), model.clone(), full).unwrap();
    assert_eq!(read(dir.path(), id.clone()).unwrap().access, full);
    assert_eq!(
        save(dir.path(), id.clone(), selection("other", Effort::Low))
            .unwrap()
            .access,
        full
    );
    let restricted = Some(AccessMode::ReadOnly);
    save_settings(dir.path(), id.clone(), model.clone(), restricted).unwrap();
    assert_eq!(read(dir.path(), id).unwrap().access, restricted);
    assert!(save_settings(dir.path(), None, model, full).is_err());
    assert_eq!(read(dir.path(), None).unwrap().access, None);
}

fn root() -> PathBuf {
    let root = std::env::temp_dir().join(format!("gui-model-settings-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&root).unwrap();
    root
}

fn selection(model: &str, effort: Effort) -> ModelSelection {
    ModelSelection {
        model: model.into(),
        effort,
    }
}

#[test]
fn conversations_and_draft_persist_independently() {
    let root = root();
    let draft = selection("draft-model", Effort::Medium);
    let first = selection("first-model", Effort::Ultra);
    let second = selection("gpt-6.3-astra", Effort::Persistent);
    save(&root, None, draft.clone()).unwrap();
    save(&root, Some("one".into()), first.clone()).unwrap();
    save(&root, Some("two".into()), second.clone()).unwrap();
    assert_eq!(read(&root, None).unwrap().selection, Some(draft));
    assert_eq!(
        read(&root, Some("one".into())).unwrap().selection,
        Some(first)
    );
    assert_eq!(
        read(&root, Some("two".into())).unwrap().selection,
        Some(second)
    );
    assert_eq!(read(&root, Some("new".into())).unwrap().revision, 0);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn revisions_order_changes_and_identical_saves_are_idempotent() {
    let root = root();
    let first = selection("one", Effort::Minimal);
    assert_eq!(save(&root, None, first.clone()).unwrap().revision, 1);
    assert_eq!(save(&root, None, first).unwrap().revision, 1);
    assert_eq!(
        save(&root, None, selection("one", Effort::High))
            .unwrap()
            .revision,
        2
    );
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn invalid_input_cannot_escape_the_settings_directory() {
    let root = root();
    for id in ["", "../other", "..", "a/b", "a\\b", "C:foo", "\n"] {
        assert!(settings_path(&root, Some(id)).is_err(), "{id:?}");
    }
    for model in ["", " ", " model", "a\nb"] {
        assert!(save(&root, None, selection(model, Effort::None)).is_err());
    }
    assert!(save(
        &root,
        None,
        selection(&"x".repeat(MAX_NAME_BYTES + 1), Effort::None)
    )
    .is_err());
    assert!(
        serde_json::from_str::<ModelSelection>(r#"{"model":"one","effort":"invalid"}"#).is_err()
    );
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn corrupted_settings_are_not_overwritten_with_defaults() {
    let root = root();
    save(&root, None, selection("one", Effort::High)).unwrap();
    let path = settings_path(&root, None).unwrap();
    fs::write(&path, "broken").unwrap();
    assert!(read(&root, None).is_err());
    assert!(save(&root, None, selection("two", Effort::Low)).is_err());
    assert_eq!(fs::read_to_string(path).unwrap(), "broken");
    fs::remove_dir_all(root).unwrap();
}

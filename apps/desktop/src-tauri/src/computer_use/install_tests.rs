use super::*;

struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("computer-use-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        Self(root)
    }
    fn home(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

#[test]
fn installs_per_home_and_revokes_running_generations() {
    let fixture = Fixture::new();
    let first = fixture.home("first");
    let second = fixture.home("second");
    install_with(&fixture.0, &first, || Ok(())).unwrap();
    install_with(&fixture.0, &second, || Ok(())).unwrap();
    let id = state::home_id(&first);
    let generation = state::read(&fixture.0, &id).unwrap().unwrap().generation;
    assert!(state::allowed(&fixture.0, &id, &generation));
    assert!(configured(&first, true).unwrap());
    disable(&fixture.0, &first, false).unwrap();
    assert!(!state::allowed(&fixture.0, &id, &generation));
    assert!(configured(&first, false).unwrap());
    assert!(!skill_path(&first).exists());
    assert!(configured(&second, true).unwrap());
    install_with(&fixture.0, &first, || Ok(())).unwrap();
    assert!(!state::allowed(&fixture.0, &id, &generation));
    disable(&fixture.0, &first, true).unwrap();
    assert!(state::read(&fixture.0, &id).unwrap().is_none());
    assert!(configured(&second, true).unwrap());
}

#[cfg(windows)]
#[test]
#[ignore = "downloads the pinned CUA release into a temporary Home"]
fn real_install_reports_the_download_and_reuses_the_verified_package() {
    use crate::computer_use::InstallProgress::{Configuring, Downloading, Installing, Verifying};
    use std::cell::RefCell;
    let mut context = tauri::test::mock_context(tauri::test::noop_assets());
    context.config_mut().app.windows.clear();
    let app = tauri::Builder::default()
        .any_thread()
        .build(context)
        .unwrap();
    let fixture = Fixture::new();
    let home = fixture.home("install");
    let events = RefCell::new(Vec::new());
    let report = |update| events.borrow_mut().push(update);
    install(app.handle(), &fixture.0, &home, &report).unwrap();
    let first = events.take();
    assert!(first.iter().any(
        |event| matches!(event, Downloading { downloaded, total: Some(total) }
        if *downloaded > 0 && downloaded < total)
    ));
    assert!(first.ends_with(&[Verifying, Installing, Configuring]));
    assert!(configured(&home, true).unwrap());
    assert!(skill_matches(&home));
    install(app.handle(), &fixture.0, &fixture.home("reuse"), &report).unwrap();
    assert_eq!(events.take(), [Configuring]);
}

#[test]
fn preserves_unrelated_config_and_refuses_foreign_entries() {
    let fixture = Fixture::new();
    let home = fixture.home("home");
    fs::create_dir_all(&home).unwrap();
    let original = "# custom settings\nmodel = 'gpt-5'\n[mcp_servers.other]\ncommand = 'other'\n";
    fs::write(home.join("config.toml"), original).unwrap();
    install_with(&fixture.0, &home, || Ok(())).unwrap();
    disable(&fixture.0, &home, true).unwrap();
    assert_eq!(
        fs::read_to_string(home.join("config.toml")).unwrap(),
        original
    );
    let foreign = format!("[mcp_servers.{MCP_SERVER}]\ncommand = 'custom'\nargs = ['mcp']\n");
    fs::write(home.join("config.toml"), &foreign).unwrap();
    assert!(matches!(
        install_with(&fixture.0, &home, || panic!("must not download")),
        Err(ComputerError::Conflict)
    ));
    assert_eq!(
        fs::read_to_string(home.join("config.toml")).unwrap(),
        foreign
    );
}

#[test]
fn failed_download_stays_disabled_and_can_be_repaired() {
    let fixture = Fixture::new();
    let home = fixture.home("home");
    assert!(install_with(&fixture.0, &home, || Err(ComputerError::Download)).is_err());
    let record = state::read(&fixture.0, &state::home_id(&home))
        .unwrap()
        .unwrap();
    assert!(!record.enabled);
    assert!(configured(&home, false).unwrap());
    install_with(&fixture.0, &home, || Ok(())).unwrap();
    assert!(configured(&home, true).unwrap());
    assert!(skill_matches(&home));
}

#[test]
fn preserves_user_skills_and_rejects_invalid_record_paths() {
    let fixture = Fixture::new();
    let home = fixture.home("home");
    fs::create_dir_all(skill_path(&home).parent().unwrap()).unwrap();
    fs::write(skill_path(&home), "user content").unwrap();
    assert!(matches!(
        install_with(&fixture.0, &home, || Ok(())),
        Err(ComputerError::Conflict)
    ));
    assert!(!home.join("config.toml").exists());
    assert!(state::path(&fixture.0, "../../elsewhere").is_err());
    assert!(state::path(&fixture.0, &"x".repeat(64)).is_err());
}

fn prepare_package(root: &Path) {
    let asset = super::super::platform::asset().unwrap();
    let directory = package::directory(root).unwrap();
    fs::create_dir_all(&directory).unwrap();
    for name in asset.files {
        fs::write(directory.join(name), "fixture").unwrap();
    }
    super::super::platform::set_executable(&package::executable(root).unwrap()).unwrap();
}

#[test]
fn restores_missing_registration_without_reinstalling_or_revoking_sessions() {
    if super::super::platform::asset().is_err() {
        return;
    }
    let fixture = Fixture::new();
    let home = fixture.home("home");
    install_with(&fixture.0, &home, || Ok(())).unwrap();
    prepare_package(&fixture.0);
    let id = state::home_id(&home);
    let generation = state::read(&fixture.0, &id).unwrap().unwrap().generation;
    fs::write(home.join("config.toml"), "# preserved\nmodel = 'custom'\n").unwrap();
    fs::remove_file(skill_path(&home)).unwrap();
    refresh_installed(&fixture.0, &home).unwrap();
    assert!(configured(&home, true).unwrap());
    assert!(skill_matches(&home));
    assert!(state::allowed(&fixture.0, &id, &generation));
    let config = fs::read_to_string(home.join("config.toml")).unwrap();
    assert!(config.starts_with("# preserved\nmodel = 'custom'\n"));
    refresh_installed(&fixture.0, &home).unwrap();
    assert_eq!(
        fs::read_to_string(home.join("config.toml")).unwrap(),
        config
    );
    disable(&fixture.0, &home, false).unwrap();
    refresh_installed(&fixture.0, &home).unwrap();
    assert!(configured(&home, false).unwrap());
    assert!(!skill_path(&home).exists());
}

#[test]
fn registration_refresh_preserves_foreign_config_and_missing_packages() {
    if super::super::platform::asset().is_err() {
        return;
    }
    let fixture = Fixture::new();
    let home = fixture.home("home");
    install_with(&fixture.0, &home, || Ok(())).unwrap();
    let foreign = format!("[mcp_servers.{MCP_SERVER}]\ncommand = 'custom'\nargs = ['mcp']\n");
    fs::write(home.join("config.toml"), &foreign).unwrap();
    refresh_installed(&fixture.0, &home).unwrap();
    prepare_package(&fixture.0);
    assert!(matches!(
        refresh_installed(&fixture.0, &home),
        Err(ComputerError::Conflict)
    ));
    assert_eq!(
        fs::read_to_string(home.join("config.toml")).unwrap(),
        foreign
    );
}

#[test]
fn skill_line_endings_do_not_require_repair() {
    let fixture = Fixture::new();
    let home = fixture.home("home");
    install_with(&fixture.0, &home, || Ok(())).unwrap();
    for content in [
        SKILL.replace("\r\n", "\n"),
        SKILL.replace("\r\n", "\n").replace('\n', "\r\n"),
    ] {
        fs::write(skill_path(&home), content).unwrap();
        assert!(skill_matches(&home));
    }
}

fn write_legacy_skill(home: &Path, content: &str) -> PathBuf {
    let path = home.join("skills").join(LEGACY_SKILL_NAME).join("SKILL.md");
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, content).unwrap();
    path
}

#[test]
fn refresh_migrates_legacy_skill_without_revoking_sessions_or_removing_sibling_files() {
    if super::super::platform::asset().is_err() {
        return;
    }
    let fixture = Fixture::new();
    let home = fixture.home("home");
    install_with(&fixture.0, &home, || Ok(())).unwrap();
    prepare_package(&fixture.0);
    let id = state::home_id(&home);
    let generation = state::read(&fixture.0, &id).unwrap().unwrap().generation;
    fs::remove_file(skill_path(&home)).unwrap();
    let legacy = write_legacy_skill(&home, LEGACY_MARKER);
    let notes = legacy.with_file_name("notes.md");
    fs::write(&notes, "user notes").unwrap();

    refresh_installed(&fixture.0, &home).unwrap();
    assert!(skill_matches(&home));
    assert!(!legacy.exists());
    assert_eq!(fs::read_to_string(notes).unwrap(), "user notes");
    assert!(state::allowed(&fixture.0, &id, &generation));
    // Also clean up a legacy entry recreated after the new skill is already current.
    write_legacy_skill(&home, LEGACY_MARKER);
    refresh_installed(&fixture.0, &home).unwrap();
    assert!(!legacy.exists());
}

#[test]
fn install_migrates_legacy_skill_only_after_successful_preparation() {
    let fixture = Fixture::new();
    let home = fixture.home("home");
    let legacy = write_legacy_skill(&home, LEGACY_MARKER);
    assert!(install_with(&fixture.0, &home, || Err(ComputerError::Download)).is_err());
    assert!(legacy.exists());
    assert!(!skill_path(&home).exists());
    install_with(&fixture.0, &home, || Ok(())).unwrap();
    assert!(skill_matches(&home));
    assert!(!legacy.exists());
}

#[test]
fn legacy_skill_survives_conflicts_and_foreign_legacy_content_is_preserved() {
    let fixture = Fixture::new();
    let home = fixture.home("home");
    let legacy = write_legacy_skill(&home, LEGACY_MARKER);
    fs::create_dir_all(skill_path(&home).parent().unwrap()).unwrap();
    fs::write(skill_path(&home), "user skill").unwrap();
    assert!(matches!(
        install_with(&fixture.0, &home, || panic!("must not prepare")),
        Err(ComputerError::Conflict)
    ));
    assert_eq!(fs::read_to_string(&legacy).unwrap(), LEGACY_MARKER);
    fs::remove_file(skill_path(&home)).unwrap();
    fs::write(&legacy, "user legacy skill").unwrap();
    install_with(&fixture.0, &home, || Ok(())).unwrap();
    disable(&fixture.0, &home, true).unwrap();
    assert_eq!(fs::read_to_string(legacy).unwrap(), "user legacy skill");
}

#[test]
fn disable_and_remove_clean_up_both_managed_skill_names() {
    for remove in [false, true] {
        let fixture = Fixture::new();
        let home = fixture.home("home");
        install_with(&fixture.0, &home, || Ok(())).unwrap();
        let legacy = write_legacy_skill(&home, LEGACY_MARKER);
        disable(&fixture.0, &home, remove).unwrap();
        assert!(!skill_path(&home).exists());
        assert!(!legacy.exists());
    }
}

#[test]
fn browser_catalog_refresh_migrates_without_driver_setup_or_connection_changes() {
    let fixture = Fixture::new();
    let home = fixture.home("home");
    refresh_skill_at(&fixture.0, &home).unwrap();
    assert!(!home.exists());
    install_with(&fixture.0, &home, || Ok(())).unwrap();
    let config = fs::read(home.join("config.toml")).unwrap();
    let id = state::home_id(&home);
    let record = fs::read(state::path(&fixture.0, &id).unwrap()).unwrap();
    fs::remove_file(skill_path(&home)).unwrap();
    let legacy = write_legacy_skill(&home, LEGACY_MARKER);

    refresh_skill_at(&fixture.0, &home).unwrap();
    assert!(skill_matches(&home));
    assert!(!legacy.exists());
    assert_eq!(fs::read(home.join("config.toml")).unwrap(), config);
    assert_eq!(
        fs::read(state::path(&fixture.0, &id).unwrap()).unwrap(),
        record
    );
    disable(&fixture.0, &home, false).unwrap();
    refresh_skill_at(&fixture.0, &home).unwrap();
    assert!(!skill_path(&home).exists());
}

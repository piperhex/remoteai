use super::*;
use crate::local_proxy::gui_images::{self, ImageSelection, ImageTool};
use tauri::async_runtime::block_on;

fn configure_plan(fixture: &Fixture, id: &str, plan: &str) {
    let path = fixture.root.join("accounts").join(id).join("usage.json");
    let mut usage = crate::storage::load_usage(&path);
    usage.plan = Some(plan.into());
    crate::storage::save_usage(&path, &usage).unwrap();
}

fn current(fixture: &Fixture, thread: Option<&str>) -> ImageTool {
    block_on(ImageTool::for_thread(fixture.app.handle(), thread))
}

fn pin(fixture: &Fixture, selection: ImageSelection) {
    block_on(gui_images::codex_gui_set_image_account(
        fixture.app.handle().clone(),
        selection,
    ))
    .unwrap();
}

#[test]
fn gui_image_tool_uses_the_generation_account_without_copying_signed_in_credentials() {
    let fixture = Fixture::new(GuiAutoSwitchMode::Sequential);
    let plus = fixture.managed_account("plus", 95.0);
    let free = fixture.managed_account("free", 80.0);
    configure_plan(&fixture, &free, " Free ");
    let home = crate::codex_home::gui_home(fixture.app.handle()).unwrap();
    let cache = home.join("auth.json");
    let managed = |id: &str| fixture.root.join("accounts").join(id).join("auth.json");
    fs::create_dir_all(&home).unwrap();
    let before = fs::read(managed(&plus)).unwrap();
    fs::write(&cache, &before).unwrap();
    account_selection::switch_account(fixture.app.handle(), account(&free)).unwrap();
    assert_eq!(current(&fixture, None), ImageTool::Disabled);
    account_selection::switch_account(fixture.app.handle(), account(&plus)).unwrap();
    assert_eq!(current(&fixture, Some("one")), ImageTool::Inherit);
    account_selection::switch_account(fixture.app.handle(), account(&free)).unwrap();
    assert_eq!(current(&fixture, Some("one")), ImageTool::Disabled);
    pin(&fixture, ImageSelection::Account { id: plus.clone() });
    assert_eq!(current(&fixture, Some("one")), ImageTool::Inherit);
    fixture.select(&plus);
    pin(&fixture, ImageSelection::Account { id: free.clone() });
    assert_eq!(current(&fixture, Some("one")), ImageTool::Disabled);
    pin(&fixture, ImageSelection::Chat);
    assert_eq!(current(&fixture, Some("one")), ImageTool::Inherit);
    assert_eq!(fs::read(&cache).unwrap(), before);
    assert_eq!(fs::read(managed(&plus)).unwrap(), before);
    fixture.assert_selection(&plus);
    fixture.assert_shared_unchanged();
}

#[test]
fn gui_image_tool_rejects_another_accounts_credentials_or_a_missing_access_token() {
    let fixture = Fixture::new(GuiAutoSwitchMode::Sequential);
    let first = fixture.managed_account("first", 90.0);
    let other = fixture.managed_account("other", 80.0);
    let managed = |id: &str| fixture.root.join("accounts").join(id).join("auth.json");
    let path = managed(&first);
    let mut original = crate::storage::read_json(&path).unwrap();
    fixture.select(&first);
    assert_eq!(current(&fixture, None), ImageTool::Inherit);
    fs::copy(managed(&other), &path).unwrap();
    assert_eq!(current(&fixture, None), ImageTool::Disabled);
    original["tokens"]["access_token"] = Value::Null;
    write_json_atomic(&path, &original).unwrap();
    assert_eq!(current(&fixture, None), ImageTool::Disabled);
    fixture.assert_selection(&first);
    fixture.assert_shared_unchanged();
}

#[test]
fn gui_image_tool_tracks_concurrent_bindings_without_reassigning_them() {
    let fixture = Fixture::new(GuiAutoSwitchMode::Concurrent);
    let plus = fixture.managed_account("plus", 90.0);
    let free = fixture.managed_account("free", 80.0);
    configure_plan(&fixture, &free, "FREE");
    fixture.select(&plus);
    fixture
        .commit(fixture.route(), &[candidate(&free)], Some("a"))
        .unwrap();
    fixture
        .commit(fixture.route(), &[candidate(&plus)], Some("b"))
        .unwrap();
    assert_eq!(current(&fixture, Some("a")), ImageTool::Disabled);
    assert_eq!(current(&fixture, Some("b")), ImageTool::Inherit);
    assert_eq!(current(&fixture, None), ImageTool::Inherit);
    assert_eq!(current(&fixture, Some("a")), ImageTool::Disabled);
    configure_plan(&fixture, &free, "plus");
    assert_eq!(current(&fixture, Some("a")), ImageTool::Inherit);
    fixture.assert_selection(&plus);
    fixture.assert_shared_unchanged();
}

#[test]
fn gui_image_tool_ignores_input_and_external_routes_and_never_falls_back_from_invalid_pins() {
    let fixture = Fixture::new(GuiAutoSwitchMode::Sequential);
    let plus = fixture.managed_account("plus", 90.0);
    let free = fixture.managed_account("free", 80.0);
    let path = fixture.root.join("accounts").join(&free).join("auth.json");
    let mut auth = crate::storage::read_json(&path).unwrap();
    auth["tokens"]["plan_type"] = json!("free");
    write_json_atomic(&path, &auth).unwrap();
    configure_plan(&fixture, &free, " ");
    fixture.select(&free);
    let selection = json!({"kind":"account","id":plus});
    write_json_atomic(
        &fixture.root.join("codex-gui-image-input-account.json"),
        &selection,
    )
    .unwrap();
    assert_eq!(current(&fixture, None), ImageTool::Disabled);
    let output = fixture.root.join("codex-gui-image-account.json");
    let provider = json!({"kind":"provider","id":"studio","model":"draw"});
    write_json_atomic(&output, &provider).unwrap();
    assert_eq!(current(&fixture, None), ImageTool::Inherit);
    fixture.select(&plus);
    for id in ["../untrusted", "000000000000000000000000"] {
        write_json_atomic(&output, &json!({"kind":"account","id":id})).unwrap();
        assert_eq!(current(&fixture, None), ImageTool::Disabled);
    }
    fs::write(&output, "invalid").unwrap();
    assert_eq!(current(&fixture, None), ImageTool::Disabled);
    fs::remove_file(output).unwrap();
    assert_eq!(current(&fixture, None), ImageTool::Inherit);
}

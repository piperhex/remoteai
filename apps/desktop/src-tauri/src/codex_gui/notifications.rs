#[cfg(windows)]
mod windows;

pub(super) fn show(app: &tauri::AppHandle, thread_id: &str, title: &str) {
    super::web::publish(
        app,
        "codex-gui-completion",
        serde_json::json!({
            "requestId": uuid::Uuid::new_v4().to_string(),
            "threadId": thread_id,
            "title": title,
        }),
    );
    #[cfg(all(test, windows))]
    if app.config().identifier.is_empty() {
        // Mock apps have no Windows notification identity. Keep their events local and avoid
        // reusing a WinRT activation factory after the previous test apartment shut down.
        return;
    }
    #[cfg(windows)]
    if let Err(error) = windows::show(app, thread_id, title) {
        eprintln!("Codex GUI could not show a completion notification: {error}");
    }
    #[cfg(not(windows))]
    {
        use tauri_plugin_notification::NotificationExt;
        let _ = thread_id;
        if app
            .notification()
            .builder()
            .title(title)
            .body(crate::storage::native_text(
                "本轮回复已完成，可以查看结果了。",
            ))
            .show()
            .is_err()
        {
            eprintln!("Codex GUI could not show a completion notification");
        }
    }
}

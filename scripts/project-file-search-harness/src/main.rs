//! JSON-line adapter for the production filename search and its filesystem regression tests.
use std::{io::BufRead, path::Path};

#[derive(Debug, thiserror::Error)]
enum GuiError {
    #[error("ProjectFiles")]
    ProjectFiles,
}
type Result<T> = std::result::Result<T, GuiError>;

fn execution_path(path: &Path) -> String {
    path.to_string_lossy()
        .trim_start_matches(r"\\?\")
        .replace('\\', "/")
}

#[path = "../../../apps/desktop/src-tauri/src/codex_gui/project_file_search.rs"]
mod search;

fn main() {
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        let Ok(input) = serde_json::from_str::<serde_json::Value>(&line) else {
            continue;
        };
        let started = std::time::Instant::now();
        let result = search::search(
            Path::new(input["cwd"].as_str().unwrap_or_default()),
            input["query"].as_str().unwrap_or_default(),
            input["searchAllDirectories"].as_bool().unwrap_or_default(),
            input["searchCursor"].as_str(),
        );
        let mut reply =
            serde_json::json!({ "id": input["id"], "ms": started.elapsed().as_millis() });
        match result {
            Ok(data) => reply["data"] = data,
            Err(error) => reply["error"] = error.to_string().into(),
        }
        println!("{reply}");
    }
}

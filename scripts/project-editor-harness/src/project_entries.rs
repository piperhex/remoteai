#[path = "../../../apps/desktop/src-tauri/src/codex_gui/project_entries/paths.rs"]
pub(super) mod paths;

#[derive(Debug)]
pub enum Error {
    Path,
    Name,
    Link,
    Exists,
    Operation,
}

type Result<T> = std::result::Result<T, Error>;

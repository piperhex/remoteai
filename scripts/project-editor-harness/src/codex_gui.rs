// Only framework adapters are substituted. Filesystem, locking, hashing and save code are production source.

// The editor's agent tools also use the project directory browser and path checks.
mod project_entries;
#[path = "../../../apps/desktop/src-tauri/src/codex_gui/project_files.rs"]
mod project_files;

pub mod error {
    #[derive(Debug, thiserror::Error)]
    pub enum GuiError {
        #[error("FileBusy")]
        FileBusy,
        #[error("FileRead")]
        FileRead,
        #[error("FileTooLarge")]
        FileTooLarge,
        #[error("FileExpired")]
        FileExpired,
        #[error("TextPreview")]
        TextPreview,
        #[error("ProjectFileWrite")]
        ProjectFileWrite,
        #[error("client.projectBrowser.thisFileChangedElsewhereCopyYourEditsBeforeReloadingIt")]
        ProjectFileConflict,
        #[error("InvalidRequest")]
        InvalidRequest,
        #[error("ProjectFiles")]
        ProjectFiles,
        #[error("ProjectEntry({0:?})")]
        ProjectEntry(super::project_entries::Error),
    }
    pub type Result<T> = std::result::Result<T, GuiError>;
}
pub mod protocol {
    pub struct GuiResponse {
        pub data: serde_json::Value,
    }

    pub fn thread_params(_: String) -> super::error::Result<serde_json::Value> {
        Err(super::error::GuiError::InvalidRequest)
    }
}

// This local file harness has no thread server. Reject any attempt to resolve a remote thread.
pub mod client {
    pub struct Client;

    impl Client {
        pub async fn request(
            &self,
            _: &str,
            _: serde_json::Value,
        ) -> super::error::Result<serde_json::Value> {
            Err(super::error::GuiError::InvalidRequest)
        }
    }
}
pub mod platform {
    pub fn execution_path(path: &std::path::Path) -> String {
        path.to_string_lossy()
            .trim_start_matches(r"\\?\")
            .replace('\\', "/")
    }
}
pub mod git {
    pub fn command(path: &std::path::Path) -> std::process::Command {
        let mut command = std::process::Command::new("git");
        command.current_dir(path);
        command
    }
}

pub async fn handle(input: serde_json::Value) -> error::Result<serde_json::Value> {
    let response = match input["operation"].as_str() {
        Some("projectFileRead") => {
            project_editor::read(
                serde_json::from_value(input).map_err(|_| error::GuiError::InvalidRequest)?,
            )
            .await?
        }
        Some("projectFileWrite") => {
            project_editor::write(
                serde_json::from_value(input).map_err(|_| error::GuiError::InvalidRequest)?,
            )
            .await?
        }
        _ => return Err(error::GuiError::InvalidRequest),
    };
    Ok(response.data)
}

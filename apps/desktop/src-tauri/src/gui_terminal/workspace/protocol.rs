use super::super::types::TerminalSize;
use csw_ssh_client::{Connect, FileAction};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all_fields = "camelCase")]
pub(crate) enum Request {
    #[serde(rename = "guiTerminalList")]
    List { cwd: Option<String> },
    #[serde(rename = "guiTerminalOpen")]
    Open {
        cwd: String,
        size: TerminalSize,
        project_cwd: Option<String>,
        npm_script: Option<String>,
    },
    #[serde(rename = "guiTerminalSshOpen")]
    SshOpen { cwd: String, request: Box<Connect> },
    #[serde(rename = "guiTerminalRead")]
    Read {
        id: String,
        cursor: Option<u64>,
        token: Option<String>,
        viewport: Option<super::viewports::Viewport>,
    },
    #[serde(rename = "guiTerminalClose")]
    Close { id: String },
    #[serde(rename = "guiTerminalWrite")]
    Write { id: String, data: String },
    #[serde(rename = "guiTerminalResize")]
    Resize { id: String, size: TerminalSize },
    #[serde(rename = "guiTerminalWriteBinary")]
    WriteBinary { id: String, data: Vec<u8> },
    #[serde(rename = "guiTerminalBinaryMode")]
    BinaryMode {
        id: String,
        token: String,
        enabled: bool,
    },
    #[serde(rename = "guiTerminalSshMonitor")]
    Monitor { id: String },
    #[serde(rename = "guiTerminalSshFiles")]
    Files { id: String, request: FileAction },
    #[serde(rename = "guiTerminalLink")]
    Link { id: String, request: Link },
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub(crate) enum Link {
    Connect { url: String },
    Read { id: String },
    Write { id: String, data: String },
    Close { id: String },
}
impl Link {
    pub(super) fn scoped(self, scope: String) -> super::super::links::LinkRequest {
        use super::super::links::LinkRequest as Request;
        match self {
            Self::Connect { url } => Request::Connect { scope, url },
            Self::Read { id } => Request::Read { scope, id },
            Self::Write { id, data } => Request::Write { scope, id, data },
            Self::Close { id } => Request::Close { scope, id },
        }
    }
}

pub(super) fn project_key(cwd: &str) -> String {
    if cwd.trim().is_empty() {
        return String::new();
    }
    let path = cwd.as_bytes();
    let windows = cwd.starts_with(r"\\")
        || cwd.starts_with("//")
        || (path.len() >= 3
            && path[0].is_ascii_alphabetic()
            && path[1] == b':'
            && matches!(path[2], b'/' | b'\\'));
    let mut normalized = cwd.to_owned();
    if windows {
        normalized = cwd.replace('\\', "/").to_lowercase();
        if let Some(unc) = normalized.strip_prefix("//?/unc/") {
            normalized = format!("//{unc}");
        } else if let Some(path) = normalized.strip_prefix("//?/") {
            normalized = path.to_owned();
        }
    }
    let trimmed = normalized.trim_end_matches('/');
    if trimmed.is_empty() {
        "/".into()
    } else {
        trimmed.to_owned()
    }
}

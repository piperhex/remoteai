use super::{
    content, file_actions, server::Assets, FileTarget, GuiState, PreviewData, PreviewError, Result,
};
use serde::Deserialize;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

/// Existing workspace targets keep their wire shape. Download previews accept identifiers only.
#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields, rename_all_fields = "camelCase")]
pub(crate) enum PreviewTarget {
    File(FileTarget),
    Download {
        download_id: String,
        owner: String,
    },
    #[cfg(windows)]
    BrowserPdf {
        browser_pdf_id: uuid::Uuid,
    },
}

impl PreviewTarget {
    pub(super) async fn resolve(&self, app: &AppHandle) -> std::result::Result<PathBuf, String> {
        let unavailable = || PreviewError::Read.to_string();
        match self {
            Self::File(target) => file_actions::resolve_target(&app.state::<GuiState>(), target)
                .await
                .map_err(|error| error.to_string()),
            Self::Download { download_id, owner } => {
                let (app, id, owner) = (app.clone(), download_id.clone(), owner.clone());
                tauri::async_runtime::spawn_blocking(move || {
                    crate::download_files::preview_path(&app, &id, &owner)
                })
                .await
                .map_err(|_| unavailable())?
                .ok_or_else(unavailable)
            }
            #[cfg(windows)]
            Self::BrowserPdf { browser_pdf_id } => {
                crate::provider_browser::downloads::pdf_path(app, *browser_pdf_id)
                    .await
                    .ok_or_else(unavailable)
            }
        }
    }

    pub(super) fn assets(&self) -> Assets {
        if matches!(self, Self::File(_)) {
            Assets::Adjacent
        } else {
            Assets::FileOnly
        }
    }

    pub(super) fn load(&self, path: &Path) -> Result<Option<PreviewData>> {
        let Some(mut data) = content::load(path)? else {
            return Ok(None);
        };
        if let Self::File(target) = self {
            data.line = target.line;
            data.column = target.column;
        } else {
            data.path = format!("/Downloads/{}", data.name);
        }
        Ok(Some(data))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn legacy_targets_and_download_ids_are_disjoint() {
        let parse = serde_json::from_value::<PreviewTarget>;
        assert!(matches!(
            parse(json!({"path":"a.pdf","threadId":null})),
            Ok(PreviewTarget::File(_))
        ));
        assert!(matches!(
            parse(json!({"downloadId":"id","owner":"alice"})),
            Ok(PreviewTarget::Download { .. })
        ));
        assert!(parse(json!({"downloadId":"id"})).is_err());
        assert!(parse(json!({"downloadId":"id","owner":"alice","path":"other.pdf"})).is_err());
        assert!(parse(json!({"browserPdfId":"../another.pdf"})).is_err());
    }
}

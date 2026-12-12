use super::*;

/// Supported routes for conversations moved to another Codex Home.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
pub(crate) enum MigrationModelProvider {
    #[serde(rename = "openai")]
    Openai,
    #[serde(rename = "codex-switch-local")]
    Local,
    #[serde(rename = "codex-switch-gui")]
    Gui,
}

#[derive(Clone, Copy)]
pub(super) struct MigrationDestination<'a> {
    pub path: &'a Path,
    pub model_provider: Option<MigrationModelProvider>,
}

impl MigrationModelProvider {
    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::Openai => "openai",
            Self::Local => "codex-switch-local",
            Self::Gui => "codex-switch-gui",
        }
    }

    /// Update only the relocated copy; rollback must retain the source provider.
    pub(super) fn apply_to_manifest(self, manifest: &mut BinManifest) {
        let Some(backup) = &mut manifest.state_backup else {
            return;
        };
        if let Some(row) = &mut backup.thread {
            self.apply_to_row(row);
        }
        for table in &mut backup.tables {
            if sync_restore::is_projection(table) {
                for row in &mut table.rows {
                    self.apply_to_row(row);
                }
            }
        }
    }

    fn apply_to_row(self, row: &mut SqliteRowSnapshot) {
        for (column, cell) in row.columns.iter().zip(&mut row.values) {
            if column == "model_provider" {
                *cell = SqliteCell::Text(self.as_str().to_string());
            }
        }
    }
}

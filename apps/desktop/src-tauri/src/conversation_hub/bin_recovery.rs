fn restore_recovered_bin_state(codex_home: &Path, item: &BinSnapshot) -> Result<(), String> {
    if bin_belongs_to_home(item, codex_home) {
        return restore_bin_state(codex_home, &item.manifest);
    }
    let manifest = relocated_bin_manifest(codex_home, &item.manifest, RestoreMode::Standard)?;
    restore_bin_state(codex_home, &manifest)
}

fn relocated_bin_manifest(
    codex_home: &Path,
    original: &BinManifest,
    mode: RestoreMode,
) -> Result<BinManifest, String> {
    let mut manifest = original.clone();
    let relative = safe_relative_path(&manifest.relative_rollout_path)
        .ok_or_else(|| "回收站中的会话路径无效".to_string())?;
    let target = codex_home.join(relative);
    manifest.original_rollout_path = target.clone();
    if let Some(visibility) = &mut manifest.state_visibility {
        visibility.rollout_path = target.to_string_lossy().into_owned();
    }
    if let Some(backup) = &mut manifest.state_backup {
        // Ordinary recovery rebuilds the local catalog. Sync also carries the timeline
        // and maps the source's local host to the destination before writing any rows.
        if mode == RestoreMode::Standard {
            backup.tables.retain(|table| !table.database.starts_with(CATALOG_PREFIX));
        }
        for snapshot in &mut backup.tables {
            relocate_bin_table(snapshot, &target);
        }
    }
    Ok(manifest)
}

fn relocate_bin_row(row: &mut SqliteRowSnapshot, target: &Path) {
    for (column, cell) in row.columns.iter().zip(&mut row.values) {
        if column == "rollout_path" {
            *cell = SqliteCell::Text(target.to_string_lossy().into_owned());
        }
    }
}

fn reset_relocated_log_id(row: &mut SqliteRowSnapshot) {
    // Log IDs are local SQLite counters. Let the destination allocate a new ID
    // so INSERT OR REPLACE cannot delete a different conversation's log entry.
    for (column, cell) in row.columns.iter().zip(&mut row.values) {
        if column == "id" {
            *cell = SqliteCell::Null;
        }
    }
}

fn relocate_bin_table(snapshot: &mut SqliteTableSnapshot, target: &Path) {
    for row in &mut snapshot.rows {
        relocate_bin_row(row, target);
        if snapshot.table == "logs" {
            reset_relocated_log_id(row);
        }
    }
}

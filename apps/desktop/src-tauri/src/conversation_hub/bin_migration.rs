fn merge_bin_snapshots(snapshots: Vec<RolloutSnapshot>) -> Vec<RolloutSnapshot> {
    let mut merged = HashMap::<String, RolloutSnapshot>::new();
    for snapshot in snapshots {
        match merged.entry(snapshot.session_id.clone()) {
            std::collections::hash_map::Entry::Vacant(entry) => {
                entry.insert(snapshot);
            }
            std::collections::hash_map::Entry::Occupied(mut entry) => {
                entry.get_mut().size_bytes += snapshot.size_bytes;
                entry
                    .get_mut()
                    .physical_paths
                    .extend(snapshot.physical_paths);
            }
        }
    }
    merged.into_values().collect()
}

fn bin_belongs_to_home(item: &BinSnapshot, codex_home: &Path) -> bool {
    safe_relative_path(&item.manifest.relative_rollout_path)
        .is_some_and(|relative| codex_home.join(relative) == item.manifest.original_rollout_path)
}

fn bin_entry_group(item: &BinSnapshot) -> (PathBuf, String) {
    (
        item.folder.parent().unwrap_or(&item.folder).to_path_buf(),
        item.manifest.session_id.clone(),
    )
}

fn live_bin_thread_ids(codex_home: &Path) -> Result<HashSet<String>, String> {
    let mut paths = Vec::new();
    for folder in ROLLOUT_FOLDERS {
        collect_rollout_paths(&codex_home.join(folder), &mut paths)?;
    }
    paths.sort();
    paths.dedup();
    let mut ids = HashSet::new();
    for logical in paths {
        let Some(path) = preferred_rollout_path(&logical) else {
            continue;
        };
        if let Some(id) = first_rollout_value(&path)?.as_ref().and_then(snapshot_id) {
            ids.insert(id);
        }
    }
    Ok(ids)
}

fn finish_interrupted_discards(
    codex_home: &Path,
    entries: &mut [BinSnapshot],
) -> Result<(), String> {
    if entries.iter().all(|item| item.manifest.detached) {
        return Ok(());
    }
    let live_ids = live_bin_thread_ids(codex_home)?;
    for item in entries.iter_mut().filter(|item| !item.manifest.detached) {
        if live_ids.contains(&item.manifest.session_id) {
            continue;
        }
        if let Err(error) = finish_bin_removal(codex_home, &item.manifest.session_id) {
            return Err(with_bin_rollback_error(
                error,
                restore_bin_state(codex_home, &item.manifest),
            ));
        }
        item.manifest.detached = true;
        write_bin_manifest(&item.folder, &item.manifest)?;
    }
    Ok(())
}

fn reconcile_thread_bin<R: Runtime>(app: &ThreadContext<R>) -> Result<(), String> {
    let _guard = bin_operation_guard()?;
    collect_bin_entries(app)?;
    Ok(())
}

//! A working-copy diff has no author. Only count paths that were exclusive to this
//! turn for the entire observation interval, including the final filesystem scan.
use super::Observation;
use crate::codex_gui::platform::comparable_path;
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, Weak},
};

#[derive(Default)]
pub(in crate::codex_gui) struct Overlap(Vec<PathBuf>);

impl Overlap {
    pub(in crate::codex_gui) fn include(&mut self, root: &Path, other: &Path) {
        let shared = if root.starts_with(other) {
            Path::new("")
        } else if let Ok(relative) = other.strip_prefix(root) {
            relative
        } else {
            return;
        };
        if !self.0.iter().any(|path| shared.starts_with(path)) {
            self.0.retain(|path| !path.starts_with(shared));
            self.0.push(shared.to_owned());
        }
    }

    pub(in crate::codex_gui) fn contains(&self, path: &str) -> bool {
        if self.0.is_empty() {
            return false;
        }
        let relative = comparable_path(path);
        self.0
            .iter()
            .any(|dir| Path::new(&relative).starts_with(dir))
    }
}

pub(super) struct Scope {
    root: PathBuf,
    overlap: Mutex<Overlap>,
}

impl Scope {
    pub(super) fn enter(directory: &Path) -> Arc<Self> {
        // App-server clients have separate journals but can write to the same checkout.
        // Weak entries also cover pending starts and expire on cancelled requests.
        static ACTIVE: Mutex<Vec<Weak<Scope>>> = Mutex::new(Vec::new());
        let scope = Arc::new(Self {
            root: comparable_path(&directory.to_string_lossy()).into(),
            overlap: Mutex::default(),
        });
        let mut active = ACTIVE.lock().unwrap_or_else(|error| error.into_inner());
        active.retain(|entry| {
            let Some(peer) = entry.upgrade() else {
                return false;
            };
            peer.overlap().include(&peer.root, &scope.root);
            scope.overlap().include(&scope.root, &peer.root);
            true
        });
        active.push(Arc::downgrade(&scope));
        scope
    }

    fn overlap(&self) -> std::sync::MutexGuard<'_, Overlap> {
        self.overlap
            .lock()
            .unwrap_or_else(|error| error.into_inner())
    }

    pub(super) fn shared(&self) -> bool {
        self.overlap().contains("")
    }

    pub(super) fn filter(
        &self,
        mut observation: Observation,
        previous: Option<&Observation>,
    ) -> Observation {
        let overlap = self.overlap();
        if overlap.0.is_empty() {
            return observation;
        }
        // A shell edit already observed before another turn started remains attributable
        // only while the same path, operation and complete preview still match.
        let confirmed: HashSet<_> = previous
            .into_iter()
            .flat_map(|last| &last.previews)
            .collect();
        observation
            .previews
            .retain(|file| !overlap.contains(&file.path) || confirmed.contains(file));
        let retained: HashSet<_> = observation.previews.iter().map(|file| &file.path).collect();
        let count = observation.paths.len();
        observation
            .paths
            .retain(|path| !overlap.contains(path) || retained.contains(path));
        observation.complete &= observation.paths.len() == count;
        observation
    }
}

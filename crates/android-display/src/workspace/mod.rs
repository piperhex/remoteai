//! Viewer-side ownership. No reducer operation owns or drops an Android session.
//! The host registry can be local or reached through an authenticated remote client.
mod geometry;
mod movement;

use crate::{Error, Result};
pub use geometry::{Dock, Grab, Hit, Point};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use uuid::Uuid;

pub const MAIN: &str = "main";
pub const NEW: &str = "new";
const RECENT_DRAGS: usize = 32;

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct Workspace {
    pub id: String,
    pub number: u32,
    pub tabs: Vec<Uuid>,
    pub selected: Option<Uuid>,
    pub pinned: bool,
    pub fullscreen: bool,
}

impl Workspace {
    fn new(id: String, number: u32) -> Self {
        Self {
            id,
            number,
            tabs: Vec::new(),
            selected: None,
            pinned: false,
            fullscreen: false,
        }
    }

    fn repair(&mut self, previous: usize, live: &HashSet<Uuid>) {
        if self.selected.is_some_and(|id| self.tabs.contains(&id)) {
            return;
        }
        let at = previous.min(self.tabs.len());
        let mut neighbors = self.tabs[at..].iter().chain(self.tabs[..at].iter().rev());
        self.selected = neighbors
            .clone()
            .find(|id| live.contains(*id))
            .or_else(|| neighbors.next())
            .copied();
    }

    fn replace(&mut self, old: Uuid, next: Uuid) {
        if let Some(index) = self.tabs.iter().position(|id| *id == old) {
            self.tabs[index] = next;
            if self.selected == Some(old) {
                self.selected = Some(next);
            }
        }
    }
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct Drag {
    pub token: Uuid,
    pub source: String,
    pub id: Uuid,
    pub hit: Option<Hit>,
    pub floating: Option<String>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct Transfer {
    pub token: Uuid,
    pub source: String,
    pub target: String,
    pub ids: Vec<Uuid>,
    pub active: Uuid,
    pub index: usize,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Catalog {
    pub ids: Vec<Uuid>,
    pub live: Vec<Uuid>,
    pub selected: Option<Uuid>,
    pub replace: Option<(Uuid, Uuid)>,
    /// Replacements observed in a host update, possibly from another viewer.
    #[serde(default)]
    pub replacements: Vec<(Uuid, Uuid)>,
    /// Newly created displays requested by existing detached windows.
    #[serde(default)]
    pub launches: Vec<(Uuid, String)>,
}

/// Native adapters supply a fresh hit test for each pointer operation, including mouse-up.
#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    Sync {
        catalog: Catalog,
    },
    Select {
        id: Uuid,
    },
    Move {
        id: Uuid,
        target: String,
        index: Option<usize>,
        all: bool,
    },
    Drag {
        token: Uuid,
        id: Uuid,
        point: Point,
        drop: bool,
    },
    Cancel {
        token: Uuid,
    },
    Bind {
        id: Uuid,
        binding: Uuid,
    },
    Unbind {
        id: Uuid,
        binding: Uuid,
    },
    Frame {
        token: Uuid,
        binding: Uuid,
    },
    Pin {
        pinned: bool,
    },
    Fullscreen {
        enabled: bool,
    },
    Lost,
    Inspect,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Renderer {
    workspace: String,
    binding: Uuid,
}

/// The snapshot contains no renderer credentials. A transfer reserves a destination but
/// the tab still belongs to its source until the prepared renderer presents its first frame.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct WorkspaceManager {
    pub windows: Vec<Workspace>,
    pub pending: Option<Transfer>,
    pub drag: Option<Drag>,
    #[serde(skip)]
    live: HashSet<Uuid>,
    #[serde(skip)]
    renderers: HashMap<Uuid, Renderer>,
    #[serde(skip)]
    retired: VecDeque<Uuid>,
}

impl Default for WorkspaceManager {
    fn default() -> Self {
        Self {
            windows: vec![Workspace::new(MAIN.to_owned(), 0)],
            pending: None,
            drag: None,
            live: HashSet::new(),
            renderers: HashMap::new(),
            retired: VecDeque::new(),
        }
    }
}

impl WorkspaceManager {
    pub fn view(&self, id: &str) -> Result<&Workspace> {
        self.windows
            .iter()
            .find(|w| w.id == id)
            .ok_or(Error::Unavailable)
    }

    fn edit(&mut self, id: &str) -> Result<&mut Workspace> {
        self.windows
            .iter_mut()
            .find(|w| w.id == id)
            .ok_or(Error::Unavailable)
    }

    pub fn owner(&self, id: Uuid) -> Result<&Workspace> {
        self.windows
            .iter()
            .find(|w| w.tabs.contains(&id))
            .ok_or(Error::Closed)
    }

    /// A prepared renderer may read only the moving display. It cannot inject input yet.
    pub fn renderer(&self, id: Uuid) -> Option<&str> {
        if let Some(plan) = &self.pending {
            if plan.active == id {
                return Some(&plan.target);
            }
            if plan.ids.contains(&id) || self.view(&plan.target).ok()?.selected == Some(id) {
                return None;
            }
        }
        let owner = self.owner(id).ok()?;
        (owner.selected == Some(id)).then_some(owner.id.as_str())
    }

    pub fn bound(&self, actor: &str, id: Uuid, binding: Uuid) -> bool {
        self.renderer(id) == Some(actor)
            && self
                .renderers
                .get(&id)
                .is_some_and(|r| r.workspace == actor && r.binding == binding)
    }

    pub fn controls(&self, actor: &str, id: Uuid, binding: Uuid) -> bool {
        self.bound(actor, id, binding) && self.owner(id).is_ok_and(|w| w.id == actor)
    }

    /// Identify a viewer left behind by a failed handoff or an unresponsive
    /// dashboard. Only native cleanup needs the token, never a layout snapshot.
    pub fn viewer(&self, workspace: &str) -> Option<(Uuid, Uuid)> {
        self.renderers.iter().find_map(|(id, renderer)| {
            (renderer.workspace == workspace).then_some((*id, renderer.binding))
        })
    }

    /// Apply on a working copy, publishing only after any native window operation succeeds.
    pub fn apply(&mut self, actor: &str, action: Action, hit: Option<Hit>) -> Result<()> {
        self.view(actor)?;
        let gesture = match &action {
            Action::Drag { token, .. } if self.retired.contains(token) => {
                return Err(Error::Replaced)
            }
            Action::Drag { token, .. } => Some(*token),
            _ => self.drag.as_ref().map(|d| d.token),
        };
        self.reduce(actor, action, hit)?;
        self.compact();
        // A lost window or deadline can retire a drag before the coordinator
        // sees our notification. Never interpret a late release as a new drag.
        if let Some(token) = gesture.filter(|_| self.drag.is_none()) {
            if self.retired.len() == RECENT_DRAGS {
                self.retired.pop_front();
            }
            self.retired.push_back(token);
        }
        Ok(())
    }

    fn reduce(&mut self, actor: &str, action: Action, hit: Option<Hit>) -> Result<()> {
        match action {
            Action::Sync { catalog } if actor == MAIN => self.sync(catalog)?,
            Action::Select { id } => self.choose(actor, id)?,
            Action::Move {
                id,
                target,
                index,
                all,
            } => self.transfer(actor, id, (target, index), all)?,
            Action::Drag {
                token, id, drop, ..
            } => self.track(actor, (token, id), hit, drop)?,
            Action::Cancel { token } => self.cancel(actor, token)?,
            Action::Bind { id, binding }
                if self.renderer(id) == Some(actor) && !binding.is_nil() =>
            {
                self.renderers.insert(
                    id,
                    Renderer {
                        workspace: actor.to_owned(),
                        binding,
                    },
                );
            }
            Action::Unbind { id, binding } => {
                if self.bound(actor, id, binding) {
                    self.renderers.remove(&id);
                }
            }
            Action::Frame { token, binding } => self.commit(actor, token, binding)?,
            Action::Pin { pinned } if actor != MAIN => self.edit(actor)?.pinned = pinned,
            Action::Fullscreen { enabled } if actor != MAIN => {
                self.edit(actor)?.fullscreen = enabled
            }
            Action::Lost if actor != MAIN => self.lost(actor)?,
            Action::Inspect => return Ok(()),
            _ => return Err(Error::Invalid),
        }
        Ok(())
    }

    fn choose(&mut self, actor: &str, id: Uuid) -> Result<()> {
        let owner = self.owner(id)?.id.clone();
        if actor != MAIN && actor != owner {
            return Err(Error::Invalid);
        }
        if self.pending.is_some() || self.drag.is_some() {
            return Err(Error::Busy);
        }
        self.edit(&owner)?.selected = Some(id);
        Ok(())
    }

    fn compact(&mut self) {
        // A catalog refresh can close the last tab in a hovered destination
        // before the OS sends Destroyed. Retire the gesture at the same time,
        // so a late mouse-up cannot turn the intended merge into a tear-off.
        if self
            .drag
            .as_ref()
            .and_then(|d| d.hit.as_ref())
            .is_some_and(|hit| {
                hit.target != MAIN && self.view(&hit.target).is_ok_and(|w| w.tabs.is_empty())
            })
        {
            self.drag = None;
        }
        let target = self.pending.as_ref().map(|p| &p.target);
        let floating = self.drag.as_ref().and_then(|d| d.floating.as_ref());
        self.windows.retain(|w| {
            w.id == MAIN || !w.tabs.is_empty() || Some(&w.id) == target || Some(&w.id) == floating
        });
        let mut bindings = std::mem::take(&mut self.renderers);
        bindings.retain(|id, r| self.renderer(*id) == Some(&r.workspace) && self.live.contains(id));
        self.renderers = bindings;
    }

    fn place_tabs(
        &mut self,
        ids: &HashSet<Uuid>,
        replacements: impl Iterator<Item = (Uuid, Uuid)>,
        launches: Vec<(Uuid, String)>,
    ) {
        for (old, next) in replacements {
            if ids.contains(&old) || !ids.contains(&next) || self.owner(next).is_ok() {
                continue;
            }
            if let Some(window) = self.windows.iter_mut().find(|w| w.tabs.contains(&old)) {
                window.replace(old, next);
            }
        }
        for (id, target) in launches {
            // A late reply cannot take an existing tab or revive a closed window.
            if !ids.contains(&id) || self.owner(id).is_ok() {
                continue;
            }
            if let Some(window) = self
                .windows
                .iter_mut()
                .find(|w| w.id == target && !w.tabs.is_empty())
            {
                window.tabs.push(id);
            }
        }
    }

    fn sync(&mut self, catalog: Catalog) -> Result<()> {
        let ids: HashSet<_> = catalog.ids.iter().copied().collect();
        if ids.len() != catalog.ids.len() || ids.len() > 512 || ids.contains(&Uuid::nil()) {
            return Err(Error::Invalid);
        }
        let first = self.windows.iter().all(|w| w.tabs.is_empty());
        self.live = catalog
            .live
            .into_iter()
            .filter(|id| ids.contains(id))
            .collect();
        if self
            .drag
            .as_ref()
            .is_some_and(|d| !self.live.contains(&d.id))
        {
            self.drag = None;
        }
        if self.pending.as_ref().is_some_and(|p| {
            !self.live.contains(&p.active) || p.ids.iter().any(|id| !ids.contains(id))
        }) {
            self.pending = None;
        }
        self.place_tabs(
            &ids,
            catalog.replace.into_iter().chain(catalog.replacements),
            catalog.launches,
        );
        for window in &mut self.windows {
            let at = window
                .tabs
                .iter()
                .position(|id| Some(*id) == window.selected)
                .unwrap_or(0);
            window.tabs.retain(|id| ids.contains(id));
            window.repair(at, &self.live);
        }
        self.restore_order(&catalog.ids);
        let main = &mut self.windows[0];
        if first {
            main.selected = catalog
                .selected
                .filter(|id| main.tabs.contains(id))
                .or_else(|| main.tabs.first().copied());
        }
        main.repair(0, &self.live);
        Ok(())
    }

    /// Insert new sessions next to their remembered neighbors without changing the
    /// relative order or workspace of any live tab. An unknown app goes at the end.
    fn restore_order(&mut self, order: &[Uuid]) {
        let mut at = self.windows[0].tabs.len();
        for id in order.iter().rev() {
            if let Some(index) = self.windows[0].tabs.iter().position(|tab| tab == id) {
                at = index;
            } else if self.owner(*id).is_err() {
                self.windows[0].tabs.insert(at, *id);
            }
        }
    }
}

#[cfg(test)]
mod tests;

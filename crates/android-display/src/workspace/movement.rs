use super::*;

impl WorkspaceManager {
    fn allocate(&mut self) -> String {
        let id = Uuid::new_v4().to_string();
        let mut number = 1;
        while self.windows.iter().any(|w| w.number == number) {
            number += 1;
        }
        self.windows.push(Workspace::new(id.clone(), number));
        id
    }

    pub(super) fn track(
        &mut self,
        actor: &str,
        cursor: (Uuid, Uuid),
        hit: Option<Hit>,
        drop: bool,
    ) -> Result<()> {
        let (token, id) = cursor;
        if token.is_nil() || self.owner(id)?.id != actor || !self.live.contains(&id) {
            return Err(Error::Invalid);
        }
        if self.pending.is_some()
            || self
                .drag
                .as_ref()
                .is_some_and(|d| d.token != token || d.id != id || d.source != actor)
        {
            return Err(Error::Busy);
        }
        if let Some(hit) = &hit {
            self.view(&hit.target)?;
        }
        let mut floating = self.drag.as_ref().and_then(|d| d.floating.clone());
        if hit.is_none() && floating.is_none() {
            floating = Some(if actor != MAIN && self.view(actor)?.tabs.len() == 1 {
                actor.to_owned()
            } else {
                self.allocate()
            });
        }
        if !drop {
            self.drag = Some(Drag {
                id,
                token,
                source: actor.to_owned(),
                hit,
                floating,
            });
            return Ok(());
        }
        self.drag = None;
        let destination = match hit {
            Some(hit) => (hit.target, Some(hit.index)),
            None => (floating.ok_or(Error::Unavailable)?, None),
        };
        self.transfer(actor, id, destination, false)
    }

    pub(super) fn transfer(
        &mut self,
        actor: &str,
        id: Uuid,
        destination: (String, Option<usize>),
        all: bool,
    ) -> Result<()> {
        if self.pending.is_some() || self.drag.is_some() {
            return Err(Error::Busy);
        }
        let (mut target, index) = destination;
        let source = self.owner(id)?;
        if source.id != actor || (all && (actor == MAIN || target != MAIN)) {
            return Err(Error::Invalid);
        }
        if target == actor {
            return self.reorder(actor, id, index);
        }
        let ids = if all { source.tabs.clone() } else { vec![id] };
        let active = if self.live.contains(&id) {
            id
        } else {
            ids.iter()
                .copied()
                .find(|entry| self.live.contains(entry))
                .unwrap_or(id)
        };
        if !self.live.contains(&active) && target != MAIN {
            return Err(Error::Disconnected);
        }
        if target == NEW {
            target = self.allocate();
        }
        let len = self.view(&target)?.tabs.len();
        let plan = Transfer {
            token: Uuid::new_v4(),
            source: actor.to_owned(),
            target,
            ids,
            active,
            index: index.unwrap_or(len).min(len),
        };
        if !self.live.contains(&active) {
            // Interrupted tabs have no renderer to hand off. Keep them recoverable on the main page.
            self.insert(plan)?;
        } else {
            self.pending = Some(plan);
        }
        Ok(())
    }

    fn reorder(&mut self, actor: &str, id: Uuid, index: Option<usize>) -> Result<()> {
        let window = self.edit(actor)?;
        let previous = window
            .tabs
            .iter()
            .position(|tab| *tab == id)
            .ok_or(Error::Closed)?;
        let slot = index.unwrap_or(previous).min(window.tabs.len());
        window.tabs.remove(previous);
        window.tabs.insert(slot - usize::from(slot > previous), id);
        window.selected = Some(id);
        Ok(())
    }

    pub(super) fn commit(&mut self, actor: &str, token: Uuid, binding: Uuid) -> Result<()> {
        let plan = self.pending.as_ref().ok_or(Error::Replaced)?;
        if plan.target != actor
            || plan.token != token
            || !self.bound(actor, plan.active, binding)
            || !self.live.contains(&plan.active)
        {
            return Err(Error::Replaced);
        }
        let plan = self.pending.take().ok_or(Error::Replaced)?;
        self.insert(plan)
    }

    fn insert(&mut self, plan: Transfer) -> Result<()> {
        let source = self
            .windows
            .iter_mut()
            .find(|w| w.id == plan.source)
            .ok_or(Error::Unavailable)?;
        let at = source
            .tabs
            .iter()
            .position(|id| Some(*id) == source.selected)
            .unwrap_or(0);
        source.tabs.retain(|id| !plan.ids.contains(id));
        source.repair(at, &self.live);
        let target = self.edit(&plan.target)?;
        let slot = plan.index.min(target.tabs.len());
        target.tabs.splice(slot..slot, plan.ids);
        target.selected = Some(plan.active);
        Ok(())
    }

    pub(super) fn cancel(&mut self, actor: &str, token: Uuid) -> Result<()> {
        if self.pending.as_ref().is_some_and(|p| {
            p.token == token && (actor == MAIN || p.source == actor || p.target == actor)
        }) {
            self.pending = None;
        } else if self
            .drag
            .as_ref()
            .is_some_and(|d| d.token == token && (actor == MAIN || d.source == actor))
        {
            self.drag = None;
        } else {
            return Err(Error::Replaced);
        }
        Ok(())
    }

    pub(super) fn lost(&mut self, actor: &str) -> Result<()> {
        if self
            .pending
            .as_ref()
            .is_some_and(|p| p.source == actor || p.target == actor)
        {
            self.pending = None;
        }
        if self.drag.as_ref().is_some_and(|d| {
            d.source == actor
                || d.floating.as_deref() == Some(actor)
                || d.hit.as_ref().is_some_and(|hit| hit.target == actor)
        }) {
            self.drag = None;
        }
        let source = self.edit(actor)?;
        let tabs = std::mem::take(&mut source.tabs);
        let selected = source.selected;
        let main = self.edit(MAIN)?;
        if main.tabs.is_empty() {
            main.selected = selected;
        }
        main.tabs.extend(tabs);
        Ok(())
    }
}

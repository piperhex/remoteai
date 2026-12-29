import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { GuiState } from '../../../../../shared/conversation/types';
import { PROJECT_DESKTOP, type ProjectPage, type ProjectRow } from '../../../../../shared/chat/directory/projects';
import { useProjectPages } from '../../../../../shared/chat/directory/useProjectPages';
import { codexIndex, pinnedChatCounts, readProjectIndex, readSummaries } from './projectIndex';
import type { GuiController } from './controller';
import { phoneThreads } from '../../../../../shared/conversation/phoneThreads';

/** The desktop's ordinary list remains available to legacy peers and to standalone search. */
export function useLocalProjects(state: GuiState, controller: GuiController) {
  const [catalog, setCatalog] = useState<{ archived: boolean; rows: ProjectRow[] }>();
  const { archived, connection, search } = state;
  const ready = connection === 'ready' && !search;
  const previous = useRef(state.threads);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const ids = new Set(state.threads.map(thread => thread.id));
    if (previous.current.some(thread => !ids.has(thread.id))) setRevision(value => value + 1);
    previous.current = state.threads;
  }, [state.threads]);
  useEffect(() => {
    if (!ready || state.loading) return;
    let current = true;
    void readProjectIndex(archived).then(rows => {
      if (current) setCatalog({ rows, archived });
    }).catch(() => {
      // An unavailable local index must leave normal thread/list paging usable.
      if (current) setCatalog(undefined);
    });
    return () => { current = false; };
  }, [ready, archived, state.loading, revision]);
  const rows = catalog?.archived === archived && !search ? catalog.rows : undefined;
  const index = useMemo(() => rows && codexIndex(
    rows.filter(row => phoneThreads.matches(row.id, state.phone?.deviceId)), state, archived, true),
    [rows, archived, state.phone?.deviceId, state.threads, state.grouping, state.projectOverrides,
      state.projects, state.pins,
      state.pinnedProjects, state.threadReadState, state.pendingRequest]);
  const current = useRef(index);
  current.current = index;
  const load = useCallback(async (page: ProjectPage) => {
    const ids = current.current?.select(page, PROJECT_DESKTOP.page);
    if (!ids?.length) return;
    try {
      const threads = await readSummaries(ids, archived);
      controller.appendProjectSummaries(threads.filter(thread => current.current?.get(thread.id)), archived);
      if (threads.length < ids.length) setRevision(value => value + 1);
    } catch (error) { controller.report(error); return false; }
  }, [controller, archived]);
  const pages = useProjectPages({ ready: ready && !state.loading, archived, projects: index?.headings(),
    load, sending: state.sending });
  const pinnedCounts = useMemo(() => pinnedChatCounts(state, index),
    [index, state.pins, state.threads, state.grouping, state.projectOverrides]);
  return { pages, indexed: !!index, pinnedCounts };
}

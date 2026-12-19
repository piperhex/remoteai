import { guiApi } from '../../../../../shared/conversation/api';
import { readProjects } from '../../../../../shared/conversation/projectCatalog';
import type { GuiState, Thread } from '../../../../../shared/conversation/types';
import { projectKey, sectionKey, type ProjectRow } from '../../../../../shared/chat/directory/projects';
import { ProjectIndex } from '../../../../../shared/chat/directory/projectIndex';
import { projectDisplayPath, projectIdentity } from '../../../../../shared/chat/projectPaths';
import { projectAssignments } from '../../../../../shared/chat/groups/model';

const pending = new Map<boolean, Promise<ProjectRow[]>>();

/** Concurrent local/remote opens share the SQLite read. A manual refresh always gets a new completed index. */
export function readProjectIndex(archived: boolean) {
  const active = pending.get(archived);
  if (active) return active;
  const request = guiApi.request<ProjectRow[]>({ operation: 'projectThreadIndex', archived })
    .then(rows => {
      if (!Array.isArray(rows)) throw new Error('Invalid project index');
      return rows;
    }).finally(() => pending.delete(archived));
  pending.set(archived, request);
  return request;
}

export function memberFor(state: GuiState, local: boolean) {
  const pins = new Set(state.pins);
  const grouped = projectAssignments(state.grouping);
  return (row: ProjectRow, running = false) => {
    const { id, updatedAt } = row;
    const cwd = projectDisplayPath(state.projectOverrides[id] ?? row.cwd);
    const pinned = pins.has(id);
    const key = local && pinned && !grouped.get(projectIdentity(cwd)) && !Object.hasOwn(state.grouping.threads, id)
      ? 'pinned' : sectionKey({ id, cwd, updatedAt }, state.grouping);
    return { id, cwd, key, updatedAt, pinned, running: running || !!state.conversations[id]?.activeTurn
      || state.pendingRequest?.threadId === id, unread: state.threadReadState[id]?.unread };
  };
}

export function codexIndex(rows: Iterable<ProjectRow>, state: GuiState, archived: boolean, local = false) {
  const names = new Map<string, string>();
  if (!archived) {
    for (const cwd of [...state.projects, ...state.pinnedProjects]) if (cwd) names.set(projectKey(cwd), '');
    for (const saved of readProjects()) names.set(projectKey(saved.path), saved.name);
  }
  const index = new ProjectIndex(names, new Set([...state.pinnedProjects.map(projectKey), 'pinned']));
  const member = memberFor(state, local);
  for (const row of rows) index.upsert(member(row));
  if (state.archived === archived) {
    for (const thread of state.threads) {
      const known = index.get(thread.id);
      if ((!known && local) || (known && thread.updatedAt >= known.updatedAt)) {
        index.upsert(member(thread, thread.status?.type === 'active'));
      }
      if (local) index.mark(thread.id);
    }
  }
  return index;
}

export function readSummaries(threadIds: string[], archived: boolean) {
  return threadIds.length ? guiApi.request<Thread[]>({ operation: 'groupThreadSummaries', threadIds, archived })
    : Promise.resolve([]);
}

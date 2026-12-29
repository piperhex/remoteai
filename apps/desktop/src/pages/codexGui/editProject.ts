import type { ProjectRow } from '../../../../../shared/chat/directory/projects';
import { readProjectEdit, type ProjectEdit } from '../../../../../shared/chat/projectEdit';
import { distinctProjectPaths, projectDisplayPath, projectIdentity } from '../../../../../shared/chat/projectPaths';
import { readProjects, saveProject, type SavedProject } from '../../../../../shared/conversation/projectCatalog';
import type { GuiState, Thread } from '../../../../../shared/conversation/types';
import { PROJECT_PREFIX } from '../../../../../shared/remote-chat/projectComputer';
import { saveGrouping } from './groupActions';
import { writePreferences } from './preferences';
import type { ProjectHost } from './projectActions';
import { loadProjectExplorer } from './projectExplorerClient';
import { readProjectIndex } from './projectIndex';
import { isThreadRunning } from './threadRunning';

const SAVE_FAILED = 'client.conversation.couldNotSaveTheProjectPleaseTryAgain';
const INVALID_FOLDER = 'client.workspaceActions.chooseAValidProjectFolder';
const PROJECT_BUSY = 'client.workspaceActions.theProjectIsBusyPleaseTryAgainShortly';

async function replacement(path: string, target: string) {
  if (path.startsWith(PROJECT_PREFIX) || target.startsWith(PROJECT_PREFIX)) {
    throw new Error('client.projectActions.fixedFolder');
  }
  const directory = await loadProjectExplorer(target).catch(() => undefined);
  if (!directory?.directory) throw new Error(INVALID_FOLDER);
  // The sidebar may only have a five-chat preview. Read membership, never the conversation bodies.
  const rows = await Promise.all([readProjectIndex(false), readProjectIndex(true)])
    .catch(() => { throw new Error(SAVE_FAILED); });
  return { path: projectDisplayPath(directory.directory), rows: rows.flat() };
}

function projectMembers(state: GuiState, rows: ProjectRow[]) {
  const folders = new Map(rows.map(row => [row.id, row.cwd]));
  for (const thread of state.threads) folders.set(thread.id, thread.cwd);
  for (const { thread } of Object.values(state.conversations)) folders.set(thread.id, thread.cwd);
  for (const [id, cwd] of Object.entries(state.projectOverrides)) folders.set(id, cwd);
  return folders;
}

function assertIdle(state: GuiState, ids: Set<string>) {
  const busy = (thread: Thread) => ids.has(thread.id) && (isThreadRunning(state, thread)
    || thread.agentActivity?.running || thread.turns?.some(turn => turn.status === 'inProgress'));
  if (state.threads.some(busy) || Object.values(state.conversations).some(value => busy(value.thread))
    || state.approvals.some(event => event.params.threadId && ids.has(event.params.threadId))
    || [...ids].some(id => state.queued[id]?.length || state.compacting === id || state.deleting === id)) {
    throw new Error('client.workspaceActions.waitForTheCurrentTaskAndQueuedMessagesToFinish');
  }
}

function replaceFolder(state: GuiState, original: string, path: string, rows: ProjectRow[]) {
  const source = projectIdentity(original);
  const destination = projectIdentity(path);
  const folders = projectMembers(state, rows);
  const known = new Set([...state.projects, ...state.pinnedProjects, ...Object.keys(state.grouping.projects),
    ...readProjects().map(project => project.path), ...folders.values()].map(projectIdentity));
  if (!known.has(source)) throw new Error('client.projectActions.changed');
  if (known.has(destination)) throw new Error('client.projectActions.folderInUse');
  const replace = (cwd: string) => projectIdentity(cwd) === source ? path : cwd;
  const ids = new Set<string>();
  for (const [id, cwd] of folders) if (projectIdentity(cwd) === source) ids.add(id);
  assertIdle(state, ids);
  const move = (thread: Thread) => ids.has(thread.id) ? { ...thread, cwd: path } : thread;
  const projectOverrides = { ...state.projectOverrides };
  for (const id of ids) projectOverrides[id] = path;
  const groups = Object.entries(state.grouping.projects).map(([cwd, group]) => [replace(cwd), group]);
  return {
    projects: distinctProjectPaths(state.projects.map(replace)),
    pinnedProjects: distinctProjectPaths(state.pinnedProjects.map(replace)),
    grouping: { ...state.grouping, projects: Object.fromEntries(groups) },
    settings: { ...state.settings, cwd: replace(state.settings.cwd) },
    threads: state.threads.map(move),
    conversations: Object.fromEntries(Object.entries(state.conversations).map(([id, value]) =>
      [id, ids.has(id) ? { ...value, thread: move(value.thread) } : value])),
    projectOverrides,
  };
}

/** Restore earlier writes if the browser cannot persist the whole edit, e.g. on a storage quota error. */
function persistEdit(state: GuiState, patch: Partial<GuiState>, previousPath: string, project: SavedProject) {
  const undo = new Map<string, string | null>();
  const storage = { setItem(key: string, value: string) {
    const before = localStorage.getItem(key);
    if (value === before) return;
    localStorage.setItem(key, value);
    undo.set(key, before);
  } };
  try {
    if (patch.projectOverrides) writePreferences({ ...state, ...patch }, storage);
    if (patch.grouping) saveGrouping(patch.grouping, storage);
    saveProject(project, { previousPath, storage });
  } catch {
    for (const [key, before] of [...undo].reverse()) {
      if (before === null) localStorage.removeItem(key);
      else localStorage.setItem(key, before);
    }
    throw new Error(SAVE_FAILED);
  }
}

/** Rebind the project on the owning computer. No directories or files are renamed or moved. */
export async function editGuiProject(host: ProjectHost, path: string, input: ProjectEdit) {
  const before = host.getSnapshot();
  if (!path || before.workspaceBusy || before.sending || before.removingProject || before.connection !== 'ready') {
    throw new Error(PROJECT_BUSY);
  }
  const edit = readProjectEdit(input);
  const source = projectIdentity(path);
  host.setWorkspaceBusy(true);
  try {
    const next = projectIdentity(edit.path) !== source ? await replacement(path, edit.path) : undefined;
    const state = host.getSnapshot();
    if (state.connection !== 'ready' || state.sending || state.removingProject) throw new Error(PROJECT_BUSY);
    const saved = readProjects().find(project => projectIdentity(project.path) === source);
    if (saved && saved.name !== edit.previousName) throw new Error('client.projectActions.changed');
    const moving = next && projectIdentity(next.path) !== source;
    const patch = moving ? replaceFolder(state, path, next.path, next.rows) : { projects: [...state.projects] };
    persistEdit(state, patch, path, { name: edit.name, path: moving ? next.path : path });
    host.patch(patch);
  } finally { host.setWorkspaceBusy(false); }
}

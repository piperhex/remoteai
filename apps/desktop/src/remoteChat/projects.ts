import { getGuiController } from '../pages/codexGui/session';
import { selectGuiProject } from '../pages/codexGui/projectSelection';
import { guiSidebar } from '../pages/codexGui/sidebarBridge';
import { readProjects } from '../../../../shared/conversation/projectCatalog';
import type { Thread } from '../../../../shared/conversation/types';
import { directoryProject, distinctChatProjects } from '../../../../shared/remote-chat/projectDirectories';
import { PROJECT_PREFIX } from '../../../../shared/remote-chat/projectComputer';
import { projectDisplayPath } from '../../../../shared/chat/projectPaths';
import type { ChatProject } from '../../../../shared/remote-chat/client/types';

export function readRemoteProjects(): ChatProject[] {
  const state = getGuiController().getSnapshot();
  const saved = readProjects().map(project => ({ cwd: project.path, label: project.name }));
  const paths = [...state.projects, ...state.threads.map(thread => effectiveProjectThread(thread).cwd)];
  return distinctChatProjects([...saved, ...paths.map(directoryProject)])
    .filter(item => !item.cwd.startsWith(PROJECT_PREFIX));
}

export function effectiveProjectThread(thread: Thread): Thread {
  if (thread.cwd?.startsWith(PROJECT_PREFIX)) return thread;
  const cwd = projectDisplayPath(getGuiController().getSnapshot().projectOverrides?.[thread.id] ?? thread.cwd);
  return cwd === thread.cwd ? thread : { ...thread, cwd };
}

export function applyProjectOverride(body: Record<string, unknown>) {
  if (!['resume', 'send', 'projectFiles', 'sideChat'].includes(String(body.operation))
    || typeof body.threadId !== 'string') return;
  const state = getGuiController().getSnapshot();
  const cwd = state.projectOverrides?.[body.threadId];
  if (cwd === undefined) return;
  const thread = state.conversations[body.threadId]?.thread ?? state.threads.find(row => row.id === body.threadId);
  if (thread?.cwd?.startsWith(PROJECT_PREFIX)) return;
  body.cwd = cwd;
  // The app-server retains the old cwd until the next turn; only the host-confirmed override may replace it.
  if (body.operation === 'projectFiles') delete body.threadId;
}

export async function selectRemoteProject(body: Record<string, unknown>) {
  const project = await selectGuiProject(getGuiController(), body);
  return body.removeFromGroup ? { ...project, sidebar: guiSidebar.snapshot() } : project;
}

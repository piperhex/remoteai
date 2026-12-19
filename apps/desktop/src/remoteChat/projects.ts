import { getGuiController } from '../pages/codexGui/session';
import { selectGuiProject } from '../pages/codexGui/projectSelection';
import { guiSidebar } from '../pages/codexGui/sidebarBridge';
import { readProjects } from '../../../../shared/conversation/projectCatalog';
import type { Thread } from '../../../../shared/conversation/types';
import { directoryProject, distinctChatProjects } from '../../../../shared/remote-chat/projectDirectories';
import { projectDisplayPath } from '../../../../shared/chat/projectPaths';
import type { ChatProject } from '../../../../shared/remote-chat/client/types';

export function readRemoteProjects(): ChatProject[] {
  const state = getGuiController().getSnapshot();
  const saved = readProjects().map(project => ({ cwd: project.path, label: project.name }));
  const paths = [...state.projects, ...state.threads.map(thread => effectiveProjectThread(thread).cwd)];
  return distinctChatProjects([...saved, ...paths.map(directoryProject)]);
}

export function effectiveProjectThread(thread: Thread): Thread {
  const cwd = projectDisplayPath(getGuiController().getSnapshot().projectOverrides?.[thread.id] ?? thread.cwd);
  return cwd === thread.cwd ? thread : { ...thread, cwd };
}

export function applyProjectOverride(body: Record<string, unknown>) {
  if (!['resume', 'send', 'projectFiles'].includes(String(body.operation)) || typeof body.threadId !== 'string') return;
  const cwd = getGuiController().getSnapshot().projectOverrides?.[body.threadId];
  if (cwd === undefined) return;
  body.cwd = cwd;
  // The app-server retains the old cwd until the next turn; only the host-confirmed override may replace it.
  if (body.operation === 'projectFiles') delete body.threadId;
}

export async function selectRemoteProject(body: Record<string, unknown>) {
  const project = await selectGuiProject(getGuiController(), body);
  return body.removeFromGroup ? { ...project, sidebar: guiSidebar.snapshot() } : project;
}

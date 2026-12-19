import { uiText } from "../../../../../shared/localization/uiText";
import { projectName } from "../../../../../shared/conversation/projectCatalog";
import type { GuiState, Thread } from "../../../../../shared/conversation/types";
import { isThreadRunning } from "./threadRunning";
import { orderThreadsByActivity } from "../../../../../shared/chat/threadOrder";
import { groupByProject, projectIdentity } from '../../../../../shared/chat/projectPaths';
import { projectKey } from '../../../../../shared/chat/directory/projects';
import { projectAssignments } from '../../../../../shared/chat/groups/model';

export function orderGuiThreads(threads: readonly Thread[], state: GuiState) {
  return orderThreadsByActivity(threads, {
    isRunning: thread => isThreadRunning(state, thread),
    isPinned: thread => state.pins.includes(thread.id),
  });
}

export function threadGroups(state: GuiState) {
  const grouped = projectAssignments(state.grouping);
  const directory = (thread: Thread) => state.projectOverrides[thread.id] ?? thread.cwd;
  const pinnedIds = new Set(state.threads.filter(thread => state.pins.includes(thread.id)
    && !grouped.get(projectIdentity(directory(thread)))).map(thread => thread.id));
  const pinned = state.threads.filter((thread) => pinnedIds.has(thread.id));
  const byProject = groupByProject(state.threads.filter(thread => !pinnedIds.has(thread.id)), directory);
  const projects = byProject.map(({ cwd, data }) => ({
    id: projectKey(cwd), label: projectName(cwd), pinned: false, cwd, threads: data,
  }));
  const pins = new Set(state.pinnedProjects.map(projectIdentity));
  projects.sort((left, right) => Number(pins.has(projectIdentity(right.cwd)))
    - Number(pins.has(projectIdentity(left.cwd))));
  return [
    ...(pinned.length ? [{ id: "pinned", label: uiText("client.conversation.pin"), pinned: true, cwd: "", threads: pinned }] : []),
    ...projects,
  ].map((group) => ({ ...group,
    threads: orderGuiThreads(group.threads, state),
  }));
}

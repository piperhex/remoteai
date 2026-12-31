import { uiText } from "../../../../../shared/localization/uiText";
import type { ReactElement } from "react";
import { App } from "antd";
import { ProjectContextMenu } from "../../../../../shared/chat/ProjectContextMenu";
import { hasProjectPath } from "../../../../../shared/chat/projectPaths";
import { useOpenProjectFolder } from "../../../../../shared/chat/useOpenProjectFolder";
import type { GuiController } from "./controller";
import type { GuiState } from "../../../../../shared/conversation/types";
import { fileApi } from "../../../../../shared/conversation/fileApi";
import { hasLocalBackend } from "../../../../../shared/platform/localBackend";
import { readProjects } from '../../../../../shared/conversation/projectCatalog';
import { PROJECT_PREFIX } from '../../../../../shared/remote-chat/projectComputer';
import { directoryProject, distinctChatProjects } from '../../../../../shared/remote-chat/projectDirectories';
import { loadProjectExplorer, mutateProjectExplorer } from './projectExplorerClient';
import styles from "./ThreadGroup.module.less";

export function ProjectGroupMenu({ path, label, chatCount, state, controller, children }: {
  path: string; label: string; chatCount: number; state: GuiState; controller: GuiController; children: ReactElement;
}) {
  const { message } = App.useApp();
  const openProject = useOpenProjectFolder(fileApi, uiText);
  const pinned = hasProjectPath(state.pinnedProjects, path);
  const remove = async () => {
    if (!await controller.projectActions.remove(path)) return false;
    void message.success(<span className="compact-confirm-copy">
      {uiText("client.conversation.projectRemovedItsConversationsAreNowInRecent")}</span>);
    return true;
  };
  const browser = () => ({ load: loadProjectExplorer, mutate: mutateProjectExplorer,
    projects: distinctChatProjects([...readProjects().map(item => ({ cwd: item.path, label: item.name })),
      ...state.projects.map(directoryProject)]).filter(item => !item.cwd.startsWith(PROJECT_PREFIX)) });
  return <ProjectContextMenu groupPath={path} label={label} pinned={pinned} removing={state.removingProject === path}
    chatCount={chatCount} editor={{ local: true, browser, save: edit => controller.projectActions.edit(path, edit) }}
    removeDisabled={state.sending || state.connection !== "ready"
      || Boolean(state.workspaceBusy || state.removingProject)}
    onPin={() => controller.projectActions.pin(path)}
    onOpen={hasLocalBackend ? () => void openProject(path) : undefined}
    onRemove={remove}
    translate={uiText} buttonClassName={styles.add}>{children}</ProjectContextMenu>;
}

import { invoke } from '../api/backend';
import { END_PORT_PROCESS, LIST_PORTS } from '../../../../shared/port-manager/protocol';
import { CODEX_STATUS_OPERATION } from '../../../../shared/codex-status/status';
import { readCodexServiceStatus } from '../api/codexServiceStatus';
import { guiApi } from '../../../../shared/conversation/api';
import { getGuiController } from '../pages/codexGui/session';
import { subscribeGuiEvent } from '../../../../shared/conversation/webEvents';
import type { CliProgress, CliRelease, RemoteCliStatus } from '../../../../shared/remote-chat/guiTools';
import { workspaceRequest } from './gitWorkspace';
import { readRemoteProjects, selectRemoteProject } from './projects';
import { PROJECT_LIST_OPERATION, PROJECT_SELECT_OPERATION } from '../../../../shared/remote-chat/projects';
import { GUI_SETTINGS_OPERATIONS } from '../../../../shared/remote-chat/guiSettings';
import { guiSettingsRequest } from './guiSettings';

// A download continues when its requesting computer disconnects and is visible after reconnecting.
let installing = false;
let progress: CliProgress | null = null;
let installError = '';

function requireIdle() {
  const state = getGuiController().getSnapshot();
  if (state.sending || state.workspaceBusy || state.approvals.length
    || Object.values(state.conversations).some(conversation => conversation.activeTurn)) {
    throw new Error('远程电脑上还有任务在运行，请等任务完成后再试。');
  }
}

async function status(): Promise<RemoteCliStatus> {
  const cli = await invoke<Pick<RemoteCliStatus, 'version' | 'release'>>('codex_gui_cli_status');
  return { ...cli, installing, progress, error: installError };
}

async function install(version: string) {
  let unsubscribe: (() => void) | undefined;
  try {
    unsubscribe = await subscribeGuiEvent<CliProgress>('codex-gui-download', value => { progress = value; });
    await invoke('codex_gui_cli_install', { version });
    // If another task started during the download, connect keeps its running server alive.
    await guiApi.connect();
  } catch { installError = '远程 Codex 更新未完成，请稍后重试。'; }
  finally { unsubscribe?.(); installing = false; }
}

export async function guiToolRequest(body: Record<string, unknown>) {
  if (GUI_SETTINGS_OPERATIONS.has(String(body.operation))) return guiSettingsRequest(body);
  switch (body.operation) {
    case LIST_PORTS: return invoke('list_port_owners');
    case END_PORT_PROCESS: return invoke('end_port_process', { target: body.target });
    case CODEX_STATUS_OPERATION: return readCodexServiceStatus();
    case 'guiBrowser': return invoke('codex_gui_browser', { request: body.request });
    case PROJECT_LIST_OPERATION: return readRemoteProjects();
    case PROJECT_SELECT_OPERATION: return selectRemoteProject(body);
    case 'guiGitWorkspace': return workspaceRequest(body.request);
    case 'guiGitSettings': return invoke('codex_gui_git_tool', { request: { ...body, operation: 'settings' } });
    case 'guiGitGenerateMessage':
      return invoke('codex_gui_git_tool', { request: { ...body, operation: 'generateMessage' } });
    case 'guiTaskReview': return invoke('codex_gui_git_tool', { request: { ...body, operation: 'review' } });
    case 'guiTaskRestore': {
      if (body.preview !== true && (typeof body.expectedVersion !== 'string'
        || !/^[a-f0-9]{64}$/.test(body.expectedVersion))) {
        throw new Error('请先预览恢复影响，再确认恢复。');
      }
      return invoke('codex_gui_undo', { request: body });
    }
    case 'guiGitRepository': return invoke('codex_gui_git_tool', { request: { ...body, operation: 'repository' } });
    case 'guiGitAction': return invoke('codex_gui_git_tool', { request: { ...body, operation: 'action' } });
    case 'guiGitRevision': return invoke('codex_gui_git_tool', { request: { ...body, operation: 'revision' } });
    case 'guiGitChanges': return invoke('codex_gui_git_tool', { request: { ...body, operation: 'changes' } });
    case 'guiGitConflict': return invoke('codex_gui_git_tool', { request: { ...body, operation: 'conflict' } });
    case 'guiGitResolveConflict':
      return invoke('codex_gui_git_tool', { request: { ...body, operation: 'resolveConflict' } });
    case 'guiGitContinueIntegration':
      return invoke('codex_gui_git_tool', { request: { ...body, operation: 'continueIntegration' } });
    case 'guiGitWorkspaceDiff':
    case 'guiGitDiff': return invoke('codex_gui_git_tool', { request: { ...body, operation: 'diff' } });
    case 'guiGitHistory': return invoke('codex_gui_git_tool', { request: { ...body, operation: 'history' } });
    case 'guiGitCommitFiles': return invoke('codex_gui_git_tool', { request: { ...body, operation: 'commitFiles' } });
    case 'guiGitCommit': return invoke('codex_gui_git_tool', { request: { ...body, operation: 'commit' } });
    case 'guiGitFileAction': return invoke('codex_gui_git_tool', { request: { ...body, operation: 'fileAction' } });
    case 'guiCliStatus': return status();
    case 'guiCliRelease': return invoke<CliRelease>('codex_gui_cli_check');
    case 'guiCliInstall': {
      if (installing) throw new Error('远程 Codex 正在更新，请稍候。');
      if (typeof body.version !== 'string' || !/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(body.version)) {
        throw new Error('版本信息无效，请重新检查版本。');
      }
      requireIdle();
      installing = true; progress = null; installError = '';
      void install(body.version);
      return status();
    }
    case 'guiReconnect':
      if (installing) throw new Error('远程 Codex 正在更新，请稍候。');
      requireIdle();
      await guiApi.connect();
      return;
    default: throw new Error('请更新远程电脑上的 Remote AI 后重试。');
  }
}

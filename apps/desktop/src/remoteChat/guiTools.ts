import { invoke } from '../api/backend';
import { END_PORT_PROCESS, LIST_PORTS } from '../../../../shared/port-manager/protocol';
import { ANDROID_DISPLAY } from '../../../../shared/android-display/protocol';
import { CODEX_STATUS_OPERATION } from '../../../../shared/codex-status/status';
import { readCodexServiceStatus } from '../api/codexServiceStatus';
import type { CliRelease } from '../../../../shared/remote-chat/guiTools';
import { cliStatus, cliVersions, installCli, reconnectCli, setCliPolicy } from './guiCliUpdates';
import { workspaceRequest } from './gitWorkspace';
import { GIT_WORKFLOW } from '../../../../shared/remote-chat/gitExtras/protocol';
import { readRemoteProjects, selectRemoteProject } from './projects';
import { PROJECT_LIST_OPERATION, PROJECT_SELECT_OPERATION } from '../../../../shared/remote-chat/projects';
import { GUI_SETTINGS_OPERATIONS } from '../../../../shared/remote-chat/guiSettings';
import { guiSettingsRequest } from './guiSettings';

export async function guiToolRequest(body: Record<string, unknown>, remoteOwner?: string) {
  if (GUI_SETTINGS_OPERATIONS.has(String(body.operation))) return guiSettingsRequest(body);
  switch (body.operation) {
    // Only the host knows the authenticated link. Never accept the owner from the RPC body.
    case ANDROID_DISPLAY: return invoke('android_display', { request: body.request, remoteOwner });
    case LIST_PORTS: return invoke('list_port_owners');
    case END_PORT_PROCESS: return invoke('end_port_process', { target: body.target });
    case CODEX_STATUS_OPERATION: return readCodexServiceStatus();
    case 'guiBrowser': return invoke('codex_gui_browser', { request: body.request });
    case PROJECT_LIST_OPERATION: return readRemoteProjects();
    case PROJECT_SELECT_OPERATION: return selectRemoteProject(body);
    case 'guiGitWorkspace': return workspaceRequest(body.request);
    case GIT_WORKFLOW: {
      const { tool, cwd, request } = body;
      if (tool === 'checks' && request && typeof request === 'object' && 'action' in request) {
        if (request.action === 'snapshot') {
          return invoke('codex_gui_git_tool', { request: { operation: 'review', cwd, action: 'commitSnapshot' } });
        }
        if (request.action === 'run' && 'check' in request && 'revision' in request) {
          return invoke('codex_gui_git_tool', { request: { operation: 'review', cwd,
            action: 'run', check: request.check, revision: request.revision } });
        }
      }
      if (tool !== 'staging' && tool !== 'timeline' && tool !== 'sync' && tool !== 'workspace') {
        throw new Error('client.gitExtras.unsupported');
      }
      return invoke('codex_gui_git_tool', { request: { operation: tool, cwd, request } });
    }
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
    case 'guiCliStatus': return cliStatus();
    case 'guiCliVersions': return cliVersions(body.page);
    case 'guiCliSetPolicy': return setCliPolicy(body.policy);
    case 'guiCliRelease': return invoke<CliRelease>('codex_gui_cli_check');
    case 'guiCliInstall': return installCli(body.version);
    case 'guiReconnect': return reconnectCli();
    default: throw new Error('请更新远程电脑上的 Remote AI 后重试。');
  }
}

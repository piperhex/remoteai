import { AGENT_STAGE, object, type RpcRequest } from '../../../../shared/remote-chat/protocol';
import { GIT_WORKFLOW, gitWorkflowRead } from '../../../../shared/remote-chat/gitExtras/protocol';
import { REMOTE_CUA_OPERATION } from './conversationToolProtocol';

export const AGENT_UNCONFIRMED = 'client.localAgent.unconfirmed';

const commands = new Set([
  'start', 'send', 'sendBatch', 'steer', 'interrupt', 'compact', 'resume', 'forkLatest',
  'goalSet', 'goalClear', 'retryCapacity', 'retryStream', 'recoveryDecide', 'petReplySend',
  'queueEnqueue', 'queueSendNow', 'queueRemove', 'queueFlush', 'queueEdit', 'queueMoveUp', 'queueMoveDown',
  'editMessage', 'deleteMessage', 'rename', 'archive', 'unarchive', 'delete', 'threadPin',
  'guiProjectSelect', 'guiProjectPin', 'guiProjectEdit', 'guiProjectRemove', 'guiAccountSelect', 'composerSet',
  'guiTerminalOpen', 'guiTerminalWrite', 'guiTerminalWriteBinary', 'guiTerminalClose', 'guiTerminalSshOpen',
  'guiTerminalSshProfileSave', 'guiTerminalSshProfileRemove', 'guiTerminalSshEnsureX11',
  'guiGitAction', 'guiGitRevision', 'guiGitCommit', 'guiGitFileAction', 'guiGitResolveConflict',
  'guiGitContinueIntegration', 'guiGitGenerateMessage', 'guiTaskRestore',
  'guiCliInstall', 'guiCliSetPolicy', 'guiReconnect', 'projectEntryAction', 'projectFileWrite', 'guiPortProcessEnd',
  'guiP2pChange', 'guiHomeChange', 'guiAutoSwitchWrite', 'guiImageAccountWrite', 'guiImageInputAccountWrite',
  'guiModelContextWrite', 'guiSystemPromptsWrite', 'guiCodexConfigPatch', 'guiCodexConfigSave', 'contextSettingsWrite',
]);
const cliCommands = new Set([
  'create', 'switchThread', 'send', 'editMessage', 'setMode', 'stop', 'approve', 'queue', 'archive', 'install',
]);

/** The command channel dispatches actions. History, files, tool details and events stay on the chat link. */
export function isAgentCommand(method: RpcRequest['method'], body: unknown): boolean {
  if (method !== 'request') return method === 'respond';
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  const input = object(body);
  if (input.operation === 'agentProjectForward') {
    const action = object(input.input);
    return action.operation !== 'agentProjectForward' && isAgentCommand('request', action);
  }
  if (input.operation === 'cliGui') return cliCommands.has(String(object(input.request).action));
  if (input.operation === 'guiGroups') return input.mutation !== undefined;
  if (input.operation === GIT_WORKFLOW) return !gitWorkflowRead(input);
  if (input.operation === 'guiGitSettings') return input.autoMessage !== undefined;
  if (input.operation === 'modelFingerprint') return !['list', 'status'].includes(String(object(input.request).action));
  if (input.operation === 'claudeAccounts' || input.operation === 'antigravityAccounts') {
    return !['list', 'poll'].includes(String(object(input.request).action));
  }
  if (input.operation === 'guiBrowser') {
    const command = object(object(input.request).command);
    if (command.action === 'userAgents') return command.selected !== undefined;
    if (command.action === 'extensions') {
      return !['list', 'discover', 'actions', 'readExport'].includes(String(object(command.request).action));
    }
    return !['list', 'selectedText', 'snapshot', 'screenshot', 'reference'].includes(String(command.action));
  }
  if (input.operation === 'guiTaskReview') return input.action === 'run' || input.action === 'createPullRequest';
  if (input.operation === 'guiFileAction') return object(input.action).type !== 'metadata';
  if (input.operation === 'guiTerminalSshFiles') {
    return !['read', 'readChunk', 'list'].includes(String(object(input.request).type));
  }
  if (input.operation === 'guiGitWorkspace') return object(input.request).operation !== 'status';
  return typeof input.operation === 'string' && commands.has(input.operation);
}

export function stageBody(method: RpcRequest['method'], body: unknown) {
  const input = object(body);
  // Keep images and attachments at the top level for the existing upload progress and framing logic.
  return { ...input, operation: AGENT_STAGE, agentMethod: method, agentOperation: input.operation };
}

export function stagedRequest(request: RpcRequest): RpcRequest {
  const { operation, agentMethod, agentOperation, ...payload } = object(request.body);
  if (operation !== AGENT_STAGE || (agentMethod !== 'request' && agentMethod !== 'respond')) {
    throw new Error(AGENT_UNCONFIRMED);
  }
  const body = agentMethod === 'respond' ? payload : { ...payload, operation: agentOperation };
  const desktop = agentMethod === 'request' && agentOperation === REMOTE_CUA_OPERATION;
  if (!desktop && !isAgentCommand(agentMethod, body)) throw new Error(AGENT_UNCONFIRMED);
  return { ...request, method: agentMethod, body };
}

export function isTicket(value: unknown): value is string {
  return typeof value === 'string'
    && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(value);
}

import { fileDownloadByteLimit, imagePreviewByteLimit, textPreviewByteLimit, videoByteLimit }
  from '../../../../shared/remote-chat/policy';
import { remoteAttachments } from '../../../../shared/remote-chat/composerAttachments';
import { validateChatImages } from '../../../../shared/remote-chat/attachments';
import { type ProjectRelay, receiveProjectOperation } from './projectRelay';
import { PROJECT_UNAVAILABLE } from '../../../../shared/remote-chat/projectComputer';
import { guiApi } from '../../../../shared/conversation/api';
import { summarizeTools } from '../../../../shared/conversation/toolDetails';
import type { ApprovalReply, GuiEvent, ListResponse, Request, SkillsResponse, Thread } from '../../../../shared/conversation/types';
import { AGENT_DISCARD, AGENT_RESULT, AGENT_STAGE, object, type ConnectionMode, type RpcRequest, type RpcResponse }
  from '../../../../shared/remote-chat/protocol';
import { chunks } from '../../../../shared/remote-chat/framing';
import { guiComposer } from '../pages/codexGui/composerBridge';
import { composerThreadId } from '../../../../shared/remote-chat/composer';
import { guiSidebar } from '../pages/codexGui/sidebarBridge';
import { chatDirectory } from './directory';
import { DIRECTORY_OPERATION } from '../../../../shared/chat/directory/protocol';
import { GROUPS_OPERATION } from '../../../../shared/chat/groups/model';
import { remoteGroups } from './groups';
import { parseHistoryVersion } from '../../../../shared/remote-chat/historySync';
import { prepareBrowserHistoryDelta } from '../../../../shared/remote-chat/browserHistory';
import { RemoteImages } from './images';
import { historyResponsePage, parseHistoryWindow, sliceHistory, type HistoryPage }
  from '../../../../shared/remote-chat/historyPage';
import { getChatPolicy } from '../../../../shared/remote-chat/policy';
import { historyNotification } from '../../../../shared/remote-chat/historyNotification';
import { LiveHistory } from './liveHistory';
import { ConversationViews } from './conversationViews';
import { CommandMetricsStore } from './commandMetrics';
import { composerCatalog } from './composerCatalog';
import { remoteQueue } from './queue';
import { readGuiAccounts, selectGuiAccount } from './guiAccounts';
import { acknowledgedMessages } from './acknowledgedMessages';
import { chatHandshake, validateChatHandshake } from '../../../../shared/remote-chat/handshake';
import { guiConnectionError } from '../../../../shared/remote-chat/connectionErrors';
import { invoke } from '../api/backend';
import type { UsageSummary } from '../../../../shared/remote-chat/usage';
import { PET_USAGE_READ, PET_USAGE_REFRESH } from '../../../../shared/companionPet/usage';
import { CONVERSATION_METRICS_OPERATION, type ConversationMetrics }
  from '../../../../shared/remote-chat/conversationMetrics';
import { TOKEN_SUMMARY_OPERATION } from '../../../../shared/remote-chat/tokenSummary';
import { encodeTokenSummary, QUOTA_HISTORY_FORMAT } from '../../../../shared/remote-chat/tokenSummaryCodec';
import { readTokenSummary, type OfficialUsageCache } from './tokenSummary';
import { CONTEXT_READ_OPERATION, CONTEXT_WRITE_OPERATION } from '../../../../shared/remote-chat/contextSettings';
import { contextSettingsRequest } from './contextSettings';
import { GIT_WORKFLOW, gitWorkflowRead } from '../../../../shared/remote-chat/gitExtras/protocol';
import { GUI_TOOL_OPERATIONS } from '../../../../shared/remote-chat/guiTools';
import { LIST_PORTS } from '../../../../shared/port-manager/protocol';
import { ANDROID_DISPLAY, transientAndroidRequest } from '../../../../shared/android-display/protocol';
import { CODEX_STATUS_OPERATION } from '../../../../shared/codex-status/status';
import { GUI_FILE_OPERATIONS } from '../../../../shared/remote-chat/files';
import { RemoteFiles } from './files';
import { RemoteDocumentTransfers } from './documentTransfers';
import { guiToolRequest } from './guiTools';
import { remoteTerminals } from './terminals';
import { deleteRemoteThread, pinRemoteThread } from './threadActions';
import { forkRemoteConversation } from './forkConversation';
import { changeRemoteMessage } from './messageEdit';
import { sendRemoteMessage } from './sendMessage';
import { AgentCommandHost } from './agentCommandHost';
import { RemoteCuaHost } from './remoteCuaHost';
import { AGENT_UNCONFIRMED } from './agentCommandProtocol';
import { RemoteDesktopHost } from '../remoteDesktop/host';
import { DESKTOP_OPERATION } from '../../../../shared/remote-desktop/protocol';
import { RemoteThreadTitles } from './threadTitles';
import { applyProjectOverride, effectiveProjectThread } from './projects';
import { PROJECT_EDIT_OPERATION, PROJECT_LIST_OPERATION, PROJECT_PIN_OPERATION, PROJECT_REMOVE_OPERATION }
  from '../../../../shared/remote-chat/projects';
import { changeRemoteProject } from './projectActions';
import { readRemoteThreadList, completeRemoteThreadListWrite, receiveRemoteThreadListEvent } from './threadList';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { RemoteDictation } from './dictation';
import { DICTATION_OPERATION } from '../../../../shared/remote-chat/dictation';
import { SYNC_OPERATION } from '../../../../shared/conversation/sync/types';
import { RemoteConversationSync } from './conversationSync';
import { GUI_CONVERSATION_TOOL_OPERATION, isConversationToolsHandshake, REMOTE_CUA_OPERATION, type ConversationToolReply }
  from './conversationToolProtocol';

const OPERATIONS = new Set([
  'sideChat',
  'recoveryList', 'recoveryDecide', 'discoveryDocument',
  'toolDetails', 'savedTurnReview',
  'processDetails', 'runningAgents',
  'projectFileRead', 'projectFileBlame', 'projectFileWrite', 'projectEntryAction',
  'suggestNextPrompt',
  'guiGitGenerateMessage',
  'downloadOpen', 'downloadBrowse', 'previewOpen',
  'fileOpen', 'fileRead', 'fileClose',
  'videoOpen', 'videoRead', 'videoClose',
  'projectDirectories',
  'models', 'list', 'read', 'start', 'resume', 'send', 'steer', 'interrupt', 'rename', 'archive', 'unarchive',
  'retryCapacity',
  'retryStream',
  'compact', 'skills', 'cozeCatalog', 'remoteComputers', 'projectFiles', 'imagePreview', 'textPreview', 'goalGet', 'goalSet', 'goalClear',
]);
const CACHE_TTL_MS = 5 * 60_000;
interface Cached {
  fingerprint: string; result: Promise<RpcResponse>; expires: number; completed: boolean; readOnly: boolean;
  terminalLink?: { terminal: unknown; stream: unknown; action: unknown };
}
function terminalLinkRequest(request: RpcRequest): Cached['terminalLink'] {
  const outer = object(request.body ?? {});
  const routed = outer.operation === 'agentProjectForward' || outer.operation === 'agentProjectUi';
  const body = routed ? object(outer.input) : outer;
  if (request.method === 'request' && body?.operation === 'guiResourceStream') {
    return { terminal: JSON.stringify([body.operation, body.resource]), stream: body.id,
      action: body.action === 'open' ? 'connect' : 'close' };
  }
  if (request.method !== 'request' || !body || !['guiTerminalLink', 'guiResourceLink'].includes(String(body.operation))
    || !body.request || typeof body.request !== 'object' || Array.isArray(body.request)) return;
  const stream = object(body.request);
  const udpActions: Record<string, string> = { udpConnect: 'connect', udpRead: 'read',
    udpWrite: 'write', udpClose: 'close' };
  return { terminal: JSON.stringify([body.operation, body.id, routed && outer.deviceId]), stream: stream.id,
    action: udpActions[String(stream.type)] ?? stream.type };
}
const READ_OPERATIONS = new Set([
  // Evicting ticket bookkeeping is safe: neither staging nor reading can run an action.
  AGENT_STAGE, AGENT_RESULT, AGENT_DISCARD,
  LIST_PORTS,
  'historyItem',
  DIRECTORY_OPERATION,
  'recoveryList',
  'toolDetails', 'savedTurnReview',
  'processDetails', 'runningAgents',
  'viewThread',
  CODEX_STATUS_OPERATION,
  'projectFileRead',
  'projectFileBlame',
  'guiFileApplications', 'guiFilePreviewClose', 'guiFilePreviewHost', 'guiFilePreviewText', 'guiResourceClose',
  'suggestNextPrompt',
  PROJECT_LIST_OPERATION,
  'downloadOpen', 'downloadBrowse', 'previewOpen',
  'guiCliStatus', 'guiCliRelease', 'guiCliVersions',
  'guiTerminalRead', 'guiTerminalList', 'guiTerminalSshProfiles', 'guiTerminalSshMonitor',
  'guiGitChanges', 'guiGitDiff', 'guiGitWorkspaceDiff', 'guiGitHistory', 'guiGitRepository', 'guiGitCommitFiles',
  'fileOpen', 'fileRead', 'fileClose',
  CONTEXT_READ_OPERATION,
  TOKEN_SUMMARY_OPERATION,
  'usageSummary',
  PET_USAGE_READ,
  'petReplyRead',
  CONVERSATION_METRICS_OPERATION,
  'projectDirectories',
  'videoOpen', 'videoRead', 'videoClose',
  'textPreview',
  'cozeCatalog', 'remoteComputers',
  'guiAccountsRead', 'syncHistory', 'imageChunk', 'imagePreview', 'models', 'list', 'read', 'goalGet', 'skills', 'projectFiles', 'queueRead',
]);
const QUEUE_OPERATIONS = new Set([
  'queueRead', 'queueEnqueue', 'queueSendNow', 'queueRemove', 'queueFlush', 'queueEdit', 'queueMoveUp', 'queueMoveDown',
]);

function operationError(error: unknown) {
  // Tauri rejects with the safe string produced by the Rust command boundary.
  if (typeof error === 'string' && error.trim()) return error;
  return error instanceof Error ? error.message : '电脑暂时无法处理请求，请稍后重试。';
}

function response(request: RpcRequest, data: unknown, mode: ConnectionMode): RpcResponse {
  const result: RpcResponse = { kind: 'response', id: request.id, data };
  // Fail just this request if an image/history exceeds the transport limit, preserving the connection.
  chunks(result, request.id, mode).next();
  return result;
}

export class ChatOperations {
  private readonly agentCommands = new AgentCommandHost();
  private readonly remoteCua = new RemoteCuaHost(this.agentCommands);
  readonly directorySessions = new Map<string, Set<string>>();
  readonly cliDirectorySessions = new Map<string, Set<string>>();
  private readonly conversationSync = new RemoteConversationSync();
  readonly views = new ConversationViews();
  private readonly dictation = new RemoteDictation();
  private readonly files = new RemoteFiles();
  private readonly documentTransfers = new RemoteDocumentTransfers();
  attachMappingStreams(owner: string, link: import('../../../../shared/remote-chat/link').ChatLink) {
    this.files.attach(owner, link);
    this.conversationSync.attach(owner, link);
  }
  readonly desktop = new RemoteDesktopHost();
  constructor(private readonly terminals: typeof remoteTerminals = remoteTerminals,
    private readonly projectRelay?: ProjectRelay) {}
  private readonly cache = new Map<string, Cached>();
  private readonly desktopReplies = new Map<string, string>();
  private readonly images = new RemoteImages();
  private readonly liveHistory = new LiveHistory();
  private readonly commandMetrics = new CommandMetricsStore();
  private readonly titles = new RemoteThreadTitles();

  execute(request: RpcRequest, mode: ConnectionMode = 'relay', owner = 'default', terminalOwner = owner)
    : Promise<RpcResponse> {
    if (typeof request.id !== 'string' || request.id.length > 160) return Promise.reject(new Error('Invalid request'));
    const outer = (request.body ?? {}) as { operation?: string; attachments?: unknown; input?: unknown };
    const routed = outer.operation === 'agentProjectForward' || outer.operation === 'agentProjectUi';
    const payload = routed ? object(outer.input) : object(outer);
    const operation = routed ? String(payload.operation) : outer.operation;
    const { attachments } = outer;
    const serialized = JSON.stringify([request.method, request.body]);
    // Retry matching must not retain Git or SSH credentials or uploaded file contents in the response cache.
    const fingerprint = routed || operation === 'agentProjectTool'
      || operation === GUI_CONVERSATION_TOOL_OPERATION || operation === AGENT_STAGE || operation === GIT_WORKFLOW
      || operation === 'discoveryDocument' || Array.isArray(attachments) || operation === 'cliGui'
      || operation === DICTATION_OPERATION || operation === SYNC_OPERATION || operation === ANDROID_DISPLAY
      || (typeof operation === 'string' && operation.startsWith('guiTerminalSsh'))
      ? bytesToHex(sha256(new TextEncoder().encode(serialized))) : serialized;
    const cacheKey = JSON.stringify([owner, request.id]);
    const cached = this.cache.get(cacheKey);
    if (cached) {
      if (cached.fingerprint !== fingerprint) return Promise.reject(new Error('Request id reused'));
      return cached.result;
    }
    if (operation === AGENT_RESULT && payload.agentOperation === REMOTE_CUA_OPERATION) {
      // A single-flight caller requesting the next result has acknowledged the last screenshot.
      const previous = this.desktopReplies.get(owner);
      if (previous) this.cache.delete(previous);
      this.desktopReplies.set(owner, cacheKey);
    }
    this.pruneTerminalLink(request, owner);
    this.prune();
    if (this.cache.size >= 512) return Promise.reject(new Error('请求较多，请稍后重试。'));
    const running = this.dispatch(request, { mode, owner, terminalOwner }).then(data => {
      if (!this.directorySessions.has(owner) || !data || typeof data !== 'object') return data;
      if ('revision' in data && 'threads' in data && 'readState' in data) return { ok: true };
      if ('sidebar' in data) { const { sidebar: _sidebar, ...rest } = data; return rest; }
      return data;
    });
    const result = running.then((data) => response(request, data, mode))
      .catch((error: unknown): RpcResponse => ({ kind: 'response', id: request.id, error: operationError(error) }));
    const readOnly = request.method === 'request' && (READ_OPERATIONS.has(operation ?? '')
      || (operation === 'modelFingerprint' && ['list', 'status'].includes(String(object(payload.request).action)))
      || (operation === 'sideChat' && (payload.action === 'list' || payload.action === 'read'))
      || (operation === 'cliGui' && ['status', 'list', 'syncList', 'read', 'catalog', 'image', 'threadLinks']
        .includes(String(object(object(request.body).request).action)))
      || gitWorkflowRead(payload)
      || (operation === 'guiGitSettings' && payload.autoMessage === undefined)
      || (operation === 'guiGitWorkspace' && object(payload.request).operation === 'status')
      || (operation === DESKTOP_OPERATION && object(request.body).action === 'signal'));
    const entry: Cached = { fingerprint, result, expires: Date.now() + CACHE_TTL_MS, completed: false, readOnly };
    entry.terminalLink = terminalLinkRequest(request);
    if (entry.terminalLink) {
      entry.readOnly = entry.terminalLink.action === 'close'; // Closing a closed stream is safe to repeat.
    }
    this.cache.set(cacheKey, entry);
    void result.then(reply => {
      entry.completed = true;
      if (entry.terminalLink?.action === 'connect' && !reply.error) {
        entry.terminalLink.stream = (reply.data as { id?: string } | undefined)?.id;
      }
      if (entry.terminalLink && reply.error) entry.readOnly = true;
      // Range reads are repeatable; caching their payloads would retain an entire file in memory.
      // Upload chunks retry fixed ranges; retaining every acknowledgement would cap large uploads at 512 requests.
      // Conversation tool writes have durable host receipts. Reads can be large and change between calls.
      if (operation === GUI_CONVERSATION_TOOL_OPERATION || operation === 'discoveryDocument'
        || (operation === 'modelFingerprint' && readOnly)
        || operation === ANDROID_DISPLAY && transientAndroidRequest(object(request.body).request)
        || operation === SYNC_OPERATION && ['read', 'write', 'list', 'homes']
        .includes(String(object(object(request.body).request).action))
        || operation === 'videoRead' || operation === 'fileRead' || operation === 'projectFileRead'
        || operation === 'toolDetails' || operation === 'historyItem' || operation === 'savedTurnReview'
        || (operation === 'cliGui' && object(object(request.body).request).detailId !== undefined)
        || operation === 'processDetails' || operation === 'runningAgents' || operation === LIST_PORTS
        || operation === 'projectFileBlame'
        || operation === 'guiFilePreviewText'
        || (operation === 'projectFileWrite' && typeof payload.upload === 'object'
          && payload.upload !== null && !Array.isArray(payload.upload)
          && !(payload.upload as Record<string, unknown>).finish)
        || (operation === 'guiTerminalSshFiles' && ['read', 'readChunk', 'list', 'uploadChunk']
          .includes(String(object(object(request.body).request).type)))
        || operation === 'guiTerminalSshProbe' || operation === 'guiTerminalSshProfiles' || operation === 'guiTerminalSshMonitor'
        || (operation === 'guiTerminalRead' && payload.cursor !== undefined)) this.cache.delete(cacheKey);
    });
    return result;
  }

  release(owner?: string) {
    this.agentCommands.release(owner);
    this.remoteCua.release(owner);
    if (owner === undefined) this.desktopReplies.clear(); else this.desktopReplies.delete(owner);
    this.projectRelay?.release(owner);
    if (owner === undefined) this.directorySessions.clear(); else this.directorySessions.delete(owner);
    if (owner === undefined) this.cliDirectorySessions.clear(); else this.cliDirectorySessions.delete(owner);
    this.conversationSync.release(owner);
    this.views.release(owner);
    this.dictation.release(owner);
    this.files.release(owner);
    this.documentTransfers.release(owner);
    this.desktop.release(owner);
    if (owner === undefined) { this.titles.clear(); this.commandMetrics.clear(); }
    for (const key of this.cache.keys()) {
      if (owner === undefined || (JSON.parse(key) as string[])[0] === owner) this.cache.delete(key);
    }
  }

  watchProjectArchive(owner: string, ...args: Parameters<import('./archiveProgress').ProjectObserver>) {
    if (!this.projectRelay) throw new Error(PROJECT_UNAVAILABLE);
    return this.projectRelay.watchArchive(owner, ...args);
  }

  watchProjectTool(owner: string, ...args: Parameters<import('./projectToolUpdates').ProjectToolObserver>) {
    if (!this.projectRelay) throw new Error(PROJECT_UNAVAILABLE);
    return this.projectRelay.watchTool(owner, ...args);
  }

  /** Subscription reads are freshly evaluated and never populate the retry-response cache. */
  readSubscription(body: Record<string, unknown>, mode: ConnectionMode, owner: string, terminalOwner: string,
    official?: OfficialUsageCache) {
    if (body.operation === TOKEN_SUMMARY_OPERATION) return readTokenSummary(body.weeks, official).then(encodeTokenSummary);
    return this.dispatch({ kind: 'request', id: 'tool-update', method: 'request', body }, { mode, owner, terminalOwner });
  }

  private async dispatch(request: RpcRequest,
    options: { mode: ConnectionMode; owner: string; terminalOwner: string }): Promise<unknown> {
    if (request.method === 'request') {
      const body = object(request.body);
      if (body.operation === AGENT_STAGE) {
        if (body.agentOperation === REMOTE_CUA_OPERATION) {
          return this.remoteCua.stage(request, options.owner);
        }
        const session = this.directorySessions.get(options.owner);
        if (!session) throw new Error(AGENT_UNCONFIRMED);
        return this.agentCommands.stage(request, {
          owner: options.owner, current: () => this.directorySessions.get(options.owner) === session,
          dispatch: original => this.dispatch(original, options),
        });
      }
      if (body.operation === AGENT_RESULT) return this.agentCommands.read(body.ticket, options.owner);
      if (body.operation === AGENT_DISCARD) return this.agentCommands.discard(body.ticket, options.owner);
      if (body.operation === 'agentProjectForward') {
        if (!this.projectRelay) throw new Error(PROJECT_UNAVAILABLE);
        return this.projectRelay.forward(options.owner, body);
      }
      if (body.operation === 'agentProjectUi') {
        const input = await receiveProjectOperation(body);
        return this.dispatch({ ...request, body: input }, options);
      }
      if (body.operation === 'agentProjectTool') {
        const params = object(body.params);
        if (params.name !== 'agent_project_call') throw new Error(PROJECT_UNAVAILABLE);
        return invoke<unknown>('agent_project_tool', { request: params.arguments }).then(
          (value): ConversationToolReply => ({ ok: true, value }),
          (error: unknown): ConversationToolReply => ({ ok: false, error: operationError(error) }),
        );
      }
      if (body.operation === GUI_CONVERSATION_TOOL_OPERATION) {
        return invoke<unknown>('codex_gui_conversation_tool', { params: body.params }).then(
          (value): ConversationToolReply => ({ ok: true, value }),
          (error: unknown): ConversationToolReply => ({ ok: false, error: operationError(error) }),
        );
      }
      if (body.operation === 'claudeAccounts') return invoke('claude_account_request', { request: body.request });
      if (body.operation === 'modelFingerprint') return invoke('model_fingerprint_request', { request: body.request });
      if (body.operation === 'antigravityAccounts') return invoke('antigravity_account_request', { request: body.request });
      if (body.operation === 'cliGui') {
        const cli = object(body.request);
        // Use the authenticated transport for the same upload policy as a native Codex send.
        const sending = cli.action === 'send' || cli.action === 'editMessage';
        const request = sending && cli.attachments !== undefined ? {
          ...cli, transferMode: options.mode === 'direct' ? 'direct' : 'relay',
          attachments: remoteAttachments(cli.attachments, options.mode,
            cli.engine === 'claude' || cli.engine === 'gemini'),
        } : cli;
        const result = await invoke<unknown>('cli_gui_request', { request });
        if (result && typeof result === 'object' && 'checkpoint' in result) {
          const streams = this.cliDirectorySessions.get(options.owner) ?? new Set<string>();
          streams.add((result.checkpoint as { stream: string }).stream);
          this.cliDirectorySessions.set(options.owner, streams);
        }
        return result;
      }
      if (body.operation === SYNC_OPERATION) return this.conversationSync.request(body, options);
      if (body.operation === DICTATION_OPERATION) return this.dictation.request(body, options.owner);
      if (GUI_FILE_OPERATIONS.has(String(body.operation))) return this.files.request(body, options.owner, options.mode);
      if (this.documentTransfers.handles(body)) return this.documentTransfers.request(body, options);
      if (body.operation === DESKTOP_OPERATION) return this.desktop.request(request.body, options.owner);
    }
    // Conversation subscriptions belong to the live connection; only terminals survive reconnection.
    return this.run(request, options);
  }

  private pruneTerminalLink(request: RpcRequest, owner: string) {
    const stream = terminalLinkRequest(request);
    if (!stream || !['read', 'write', 'close'].includes(String(stream.action))) return;
    // The next request in each single-flight direction acknowledges the preceding response.
    // Keep that response until then so transport retries cannot consume or write bytes twice.
    for (const [key, entry] of this.cache) {
      if (!entry.completed || (JSON.parse(key) as string[])[0] !== owner) continue;
      const previous = entry.terminalLink;
      if (previous && previous.terminal === stream.terminal && previous.stream === stream.stream
        && (stream.action === 'close' || previous.action === 'connect' || previous.action === stream.action)) {
        this.cache.delete(key);
      }
    }
  }

  private async run(request: RpcRequest,
    { mode, owner, terminalOwner }: { mode: ConnectionMode; owner: string; terminalOwner: string }): Promise<unknown> {
    if (request.method === 'connect') {
      const result = await this.connect(request.body);
      if (isConversationToolsHandshake(request.body)) this.remoteCua.connect(owner);
      if (object(request.body).directorySyncV1 === true && !this.directorySessions.has(owner)) {
        this.directorySessions.set(owner, new Set());
      }
      return result;
    }
    const body = { ...object(request.body) };
    if (body.operation === 'read' || body.operation === 'resume') body.pagedTurnReviews = body.pagedTurnReviews === true;
    if (request.method === 'request' && body.operation === DIRECTORY_OPERATION) {
      if (!this.directorySessions.has(owner)) throw new Error('Invalid request');
      const result = await chatDirectory.request(body);
      if ('checkpoint' in result) this.directorySessions.get(owner)?.add(result.checkpoint.stream);
      return result;
    }
    if (request.method === 'request' && body.operation === 'viewThread') {
      await this.views.select(owner, body.threadId, true, body.deferToolDetails === true);
      return {};
    }
    if (request.method === 'request' && ['syncHistory', 'read'].includes(String(body.operation))) {
      await this.views.select(owner, body.threadId, false, body.deferToolDetails === true);
      body.includeToolDetails = !this.views.deferred(owner);
    }
    if (request.method === 'request' && body.operation === GROUPS_OPERATION) return remoteGroups(body);
    if (request.method === 'request' && ['editMessage', 'deleteMessage'].includes(String(body.operation))) {
      return this.images.prepare(await changeRemoteMessage(body), String(body.threadId));
    }
    if (request.method === 'request' && body.operation === 'delete') return deleteRemoteThread(body.threadId);
    if (request.method === 'request' && body.operation === 'threadPin') return pinRemoteThread(body);
    if (request.method === 'request'
      && [PROJECT_PIN_OPERATION, PROJECT_EDIT_OPERATION, PROJECT_REMOVE_OPERATION].includes(String(body.operation))) {
      return changeRemoteProject(body);
    }
    if (request.method === 'request' && body.operation === 'forkLatest') return forkRemoteConversation(body.threadId);
    if (request.method === 'request' && GUI_TOOL_OPERATIONS.has(String(body.operation))) {
      return String(body.operation).startsWith('guiTerminal')
        ? this.terminals.request(body, terminalOwner) : guiToolRequest(body, owner);
    }
    if (request.method === 'request'
      && [CONTEXT_READ_OPERATION, CONTEXT_WRITE_OPERATION].includes(String(body.operation))) {
      return contextSettingsRequest(body);
    }
    if (request.method === 'request' && body.operation === TOKEN_SUMMARY_OPERATION) {
      const summary = await readTokenSummary(body.weeks);
      return body.quotaHistoryFormat === QUOTA_HISTORY_FORMAT ? encodeTokenSummary(summary) : summary;
    }
    if (request.method === 'request' && body.operation === 'usageSummary') {
      const threadId = composerThreadId(body.threadId);
      return threadId ? invoke<UsageSummary>('codex_gui_usage_summary', { threadId })
        : invoke<UsageSummary>('codex_gui_usage_summary');
    }
    if (request.method === 'request' && (body.operation === 'petReplyRead' || body.operation === 'petReplySend')) {
      if (typeof body.threadId !== 'string' || !body.threadId || body.threadId.length > 256
        || typeof body.turnId !== 'string' || !body.turnId || body.turnId.length > 256) return null;
      const { desktopPetReplies } = await import('../taskPet/replySource');
      const target = { threadId: body.threadId, turnId: body.turnId };
      return body.operation === 'petReplyRead' ? desktopPetReplies.readPetReply(target)
        : typeof body.text === 'string' && desktopPetReplies.sendPetReply(target, body.text);
    }
    if (request.method === 'request' && (body.operation === PET_USAGE_READ || body.operation === PET_USAGE_REFRESH)) {
      const { desktopPetUsageSource } = await import('../taskPet/usageSource');
      return body.operation === PET_USAGE_REFRESH ? desktopPetUsageSource.refresh() : desktopPetUsageSource.read();
    }
    if (request.method === 'request' && body.operation === CONVERSATION_METRICS_OPERATION) {
      if (typeof body.threadId !== 'string' || !body.threadId.trim()) throw new Error('请选择聊天后重试。');
      const metrics = await invoke<ConversationMetrics>('get_proxy_session_metrics', { threadId: body.threadId });
      return { ...metrics, ...this.commandMetrics.read(body.threadId) };
    }
    if (request.method === 'request' && body.operation === 'guiAccountsRead') return readGuiAccounts();
    if (request.method === 'request' && body.operation === 'guiAccountSelect') return selectGuiAccount(body.selection);
    if (request.method === 'request' && QUEUE_OPERATIONS.has(String(body.operation))) {
      return remoteQueue.request(body, mode);
    }
    if (request.method === 'request' && ['imagePreview', 'imageChunk'].includes(String(body.operation))) {
      return this.images.request(body, mode);
    }
    if (request.method === 'request' && body.operation === 'syncHistory') {
      if (typeof body.threadId !== 'string') throw new Error('请选择聊天后重试。');
      const known = parseHistoryVersion(body.known);
      const window = parseHistoryWindow(body.window);
      const threadId = body.threadId;
      let page: HistoryPage | undefined;
      const thread = await this.liveHistory.read(threadId, async () => {
        const result = await guiApi.request<{ thread: Thread; page?: HistoryPage }>({ operation: 'read', threadId,
          includeToolDetails: !this.views.deferred(owner),
          pagedTurnReviews: body.pagedTurnReviews === true,
          window: { ...window, pageSize: getChatPolicy().historyPageSize } });
        page = result.page;
        return result;
      });
      const current = effectiveProjectThread(this.views.deferred(owner) ? summarizeTools(thread) : thread);
      this.commandMetrics.seed(current);
      const acknowledged = acknowledgedMessages.merge(current);
      const first = acknowledged.turns?.find(turn => turn.items.length);
      const start = !page?.hasMore && first ? { turnId: first.id, itemId: first.items[0].id } : page?.start;
      // The disk reader rounds a cursor to the start of a process group. Forward reads need the exact item.
      const sliced = sliceHistory(acknowledged, page && !window.newer
        ? { start, deferProcesses: window.deferProcesses } : window);
      const { delta, images, page: sentPage, cut } = await prepareBrowserHistoryDelta(sliced.thread, known, window);
      this.images.rememberHistory(thread.id, images);
      const hasEarlier = page?.hasMore || sliced.page.hasMore;
      return { ...delta, page: historyResponsePage(sentPage, window, cut, hasEarlier) };
    }
    if (request.method === 'request' && body.operation === 'historyItem') {
      const { threadId, turnId, itemId } = body;
      if (typeof threadId !== 'string') throw new Error('client.cliGui.historyFailed');
      const window = parseHistoryWindow({ start: { turnId, itemId } });
      const thread = await this.liveHistory.read(threadId, () => guiApi.request({ operation: 'read', threadId,
        includeToolDetails: true, pagedTurnReviews: false, window }));
      const turn = thread.turns?.find(turn => turn.id === turnId);
      const item = thread.id === threadId && turn?.items.find(entry => entry.id === itemId);
      if (!item) throw new Error('client.cliGui.historyFailed');
      return this.images.prepare({ item }, threadId);
    }
    if (request.method === 'request' && body.operation === 'composerSet') {
      return guiComposer.update(body.settings, composerThreadId(body.threadId));
    }
    if (request.method === 'request' && body.operation === 'threadRead') return guiSidebar.markRead(body);
    if (request.method === 'request' && (body.operation === 'models' || body.operation === 'modelsRefresh')) {
      const threadId = composerThreadId(body.threadId);
      const composer = body.operation === 'modelsRefresh'
        ? await guiComposer.refreshModels(threadId) : await guiComposer.read(threadId);
      return { data: composer.models, nextCursor: null, composer };
    }
    if (request.method === 'respond') {
      if (typeof body.id !== 'string' && typeof body.id !== 'number') throw new Error('审批请求已失效，请刷新对话。');
      return guiApi.respond(body as ApprovalReply);
    }
    if (request.method !== 'request' || !OPERATIONS.has(String(body.operation))) {
      throw new Error('当前手机端暂不支持此操作。');
    }
    if (body.operation === 'runningAgents') {
      return guiApi.request({ operation: 'runningAgents', threadIds: body.threadIds as string[] });
    }
    if (body.operation === 'suggestNextPrompt') {
      const { completedTurnSuggestion } = await import('../pages/codexGui/completedTurnSuggestion');
      return completedTurnSuggestion(body as Extract<Request, { operation: 'suggestNextPrompt' }>);
    }
    const sidePrompt = body.operation === 'sideChat' && (body.action === 'create' || body.action === 'send');
    if (body.operation === 'start' || body.operation === 'send' || sidePrompt) {
      const settings = await guiComposer.validateSend({
        ...(sidePrompt ? { sideChat: true } : {}),
        threadId: typeof body.threadId === 'string' ? body.threadId : undefined,
        model: typeof body.model === 'string' ? body.model : undefined,
        effort: typeof body.effort === 'string' ? body.effort : undefined,
      });
      body.model = settings.model;
      if (body.operation === 'send' || (sidePrompt && body.action === 'send')) body.effort = settings.effort;
    }
    if (body.operation === 'sideChat') {
      // Resolve any project move on the host. A side chat never changes the session's primary view.
      delete body.cwd;
      if (body.action === 'create') applyProjectOverride(body);
      if (body.action === 'send') {
        body.transferMode = mode === 'direct' ? 'direct' : 'relay';
        if (Array.isArray(body.images)) validateChatImages(body.images, mode);
      }
      const result = await guiApi.request(body as Extract<Request, { operation: 'sideChat' }>);
      return typeof body.sideId === 'string' ? this.images.prepare(result, body.sideId) : result;
    }
    // The existing typed Rust boundary validates directories, thread ids, inputs and approval replies.
    const sidebarVersion = guiSidebar.version();
    if (body.operation === 'send' || body.operation === 'steer') {
      // Derive the upload provenance from this session, never from the remote request body.
      body.transferMode = mode === 'direct' ? 'direct' : 'relay';
      if (body.attachments !== undefined) body.attachments = remoteAttachments(body.attachments, mode, true);
    }
    if (body.operation === 'textPreview') body.maxBytes = textPreviewByteLimit(mode);
    if (body.operation === 'previewOpen') {
      body.maxBytes = body.preview === 'text' ? textPreviewByteLimit(mode) : imagePreviewByteLimit(mode);
      if (body.preview !== 'text') body.path = await this.images.downloadSource(body.threadId, body.path);
    }
    if (body.operation === 'fileOpen' || body.operation === 'fileRead' || body.operation === 'downloadOpen') {
      body.maxBytes = fileDownloadByteLimit(mode);
    }
    if (body.operation === 'videoOpen' || body.operation === 'videoRead') {
      body.maxBytes = videoByteLimit(mode);
    }
    applyProjectOverride(body);
    const result = body.operation === 'list' ? await readRemoteThreadList({ ...body,
      directory: this.directorySessions.has(owner) })
      : body.operation === 'send' ? await sendRemoteMessage(body as Extract<Request, { operation: 'send' }>)
      : await guiApi.request(body as unknown as Request);
    completeRemoteThreadListWrite(body, result);
    // File documents must stay byte-faithful; conversation image rewriting would corrupt embedded data URLs.
    if (['discoveryDocument', 'projectFileRead', 'projectFileBlame', 'projectFileWrite',
      'projectEntryAction', 'savedTurnReview']
      .includes(String(body.operation))) return result;
    this.titles.completed(body, result);
    if (body.operation === 'skills') return composerCatalog(result as SkillsResponse, body);
    if (body.operation === 'list') {
      const list = result as ListResponse<Thread>;
      return { ...list, data: list.data.map(({ turns: _turns, ...thread }) => effectiveProjectThread(thread)),
        sidebar: guiSidebar.observe(list.data, sidebarVersion, body.archived === true) };
    }
    if (body.operation === 'resume' || body.operation === 'send' || body.operation === 'steer') return {};
    if (body.operation === 'read') {
      const response = result as { thread: Thread };
      this.commandMetrics.seed(response.thread);
      return this.images.prepare({ ...response, thread: effectiveProjectThread(response.thread) }, String(body.threadId));
    }
    return this.images.prepare(result, String(body.threadId ?? ''));
  }

  private async connect(body: unknown) {
    validateChatHandshake(body);
    if (isConversationToolsHandshake(body)) {
      return { protocolVersion: chatHandshake.protocolVersion, conversationToolsV1: true,
        conversationAccessV1: true, conversationAppendAccessV1: true,
        agentProjectsV1: true, guiToolWatchV1: true, remoteCuaV1: true };
    }
    try {
      const approvals = await guiApi.connect({ reuseExisting: true });
      this.titles.refreshSettings();
      return { ...chatHandshake, approvals, fileBulkV1: true, filePreviewsV1: true, htmlFileStreamsV1: true,
        portStreamsV1: true, portManagerV1: true, androidDisplayV1: true, guiToolWatchV1: true,
        conversationViewsV1: true, taskRecoveryV1: true, planModeV1: true,
        sideChatV1: true, sideChatInputsV1: true, sideChatAccessV1: true,
        runningAgentsV1: true, conversationToolsV1: true, phoneChatsV1: true, agentCommandsV1: true,
        agentProjectsV1: true, codexProjectsV1: true, geminiProjectsV1: true };
    } catch (error) { throw new Error(guiConnectionError(error)); }
  }

  prepareEvent(event: GuiEvent) {
    if (event.method === 'thread/sideChat') {
      const child = event.params.sideChat?.params.threadId;
      return child ? this.images.prepare(event, child) : event;
    }
    receiveRemoteThreadListEvent(event);
    chatDirectory.receive(event);
    this.liveHistory.receive(event);
    this.commandMetrics.receive(event);
    if (event.params.thread) {
      event = { ...event, params: { ...event.params, thread: effectiveProjectThread(event.params.thread) } };
    }
    return this.images.prepare(historyNotification(event), event.params.threadId ?? event.params.thread?.id ?? '');
  }

  private prune() {
    for (const [id, entry] of this.cache) if (entry.completed && entry.expires <= Date.now()) this.cache.delete(id);
    // Frequent history/image reads must not exhaust the retry cache reserved for exactly-once mutations.
    for (const [id, entry] of this.cache) {
      if (this.cache.size < 512) break;
      if (entry.completed && entry.readOnly) this.cache.delete(id);
    }
  }
}

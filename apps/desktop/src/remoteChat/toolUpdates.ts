import { object, type RpcRequest, type RpcResponse } from '../../../../shared/remote-chat/protocol';
import { TOOL_EVENT, TOOL_UNWATCH, TOOL_WATCH } from '../../../../shared/remote-chat/toolUpdates';
import { isItemFinished } from '../../../../shared/conversation/itemStatus';
import type { Item } from '../../../../shared/conversation/types';
import { projectDeviceId, PROJECT_UNAVAILABLE } from '../../../../shared/remote-chat/projectComputer';
import { PET_USAGE_READ } from '../../../../shared/companionPet/usage';
import { CONVERSATION_METRICS_OPERATION } from '../../../../shared/remote-chat/conversationMetrics';
import { GIT_WORKFLOW, projectStatusWatch } from '../../../../shared/remote-chat/gitExtras/protocol';
import type { SyncResponse } from '../../../../shared/remote-chat/gitExtras/sync';
import { MAX_SUMMARY_WEEKS, MIN_SUMMARY_WEEKS, TOKEN_SUMMARY_OPERATION } from '../../../../shared/remote-chat/tokenSummary';
import { QUOTA_HISTORY_FORMAT } from '../../../../shared/remote-chat/tokenSummaryCodec';
import { ANDROID_DISPLAY, installingAdb, type HostState } from '../../../../shared/android-display/protocol';
import { DESKTOP_OPERATION } from '../../../../shared/remote-desktop/protocol';
import { DesktopUpdateHost } from '../remoteDesktop/hostUpdates';
import { desktopRead } from '../remoteDesktop/watchProtocol';
import { subscribeDirectory, subscribeClientUpdate } from '../../../../shared/realtime/topicStore';
import type { OfficialUsageCache } from './tokenSummary';
import { watchLocalGuiTool } from '../api/guiToolUpdates';
import { observeLatest } from './observeLatest';
import { archiveRead, observeArchive, type ProjectObserver } from './archiveProgress';
import { observeProjectTool, projectReadOperation, type ProjectToolObserver } from './projectToolUpdates';
import { receiveProjectOperation } from './projectRelay';

type Body = Record<string, unknown>;
interface Read { body: Body; delay: number; terminal?: Body; gitJob?: true }
type Event = { method: typeof TOOL_EVENT; params: { watchId: string; data?: unknown; unavailable?: true } };
const MAX_WATCHES = 128;
const text = (value: unknown, limit = 4096) => {
  if (typeof value !== 'string' || value.length > limit) throw new Error('Invalid watch');
  return value;
};

/** Rebuild every operation. No peer-provided write fields or nested RPCs may reach a read subscription. */
export function toolRead(input: unknown, routed = false): Read {
  const body = object(input);
  const operation = body.operation;
  switch (operation) {
    case 'agentProjectUi':
    case 'agentProjectForward': {
      if (routed || !projectDeviceId(body.deviceId)) break;
      const inner = toolRead(body.input, true);
      if (!projectReadOperation(inner.body.operation)
        && !(operation === 'agentProjectForward' && inner.body.operation === 'guiArchiveProgress')) break;
      if (operation === 'agentProjectUi') {
        const sender = object(body.identity);
        const identity = { userId: text(sender.userId, 256), baseUrl: text(sender.baseUrl) };
        return { ...inner, body: { operation, deviceId: body.deviceId, identity, input: inner.body } };
      }
      return { ...inner, body: { operation, deviceId: body.deviceId, input: inner.body } };
    }
    case 'browserView': {
      const { kind, threadId, tabId, session } = object(body.view);
      // Construct only passive views. The local host validates ownership and IDs again.
      if (kind === 'page' || kind === 'status') return { body: { operation,
        view: { kind, threadId: text(threadId, 128), tabId: text(tabId, 128) } }, delay: 0 };
      if (kind === 'actions') return { body: { operation, view: { kind, tabId: text(tabId, 128) } }, delay: 0 };
      if (kind === 'capture' || kind === 'measure') {
        return { body: { operation, view: { kind, session: text(session, 128) } }, delay: 0 };
      }
      break;
    }
    case 'claudeLogin': {
      const loginId = text(body.loginId, 64);
      if (!/^(?:oauth_)?[\da-f]{32}$/.test(loginId)) break;
      return { body: { operation: 'claudeAccounts', request: { action: 'poll', loginId } }, delay: 1000 };
    }
    case 'guiArchiveProgress':
      return { body: archiveRead(body), delay: 0 };
    case 'toolDetails': {
      const threadId = text(body.threadId, 200), turnId = text(body.turnId, 200), itemId = text(body.itemId, 200);
      if ([threadId, turnId, itemId].some(id => !id.trim() || /[\\/]/.test(id))) break;
      return { body: { operation, threadId, turnId, itemId }, delay: 0 };
    }
    case 'guiCliStatus':
      return { body: { operation }, delay: 15_000 };
    case ANDROID_DISPLAY:
      if (object(body.request).action !== 'state') break;
      return { body: { operation, request: { action: 'state' } }, delay: 5000 };
    case DESKTOP_OPERATION:
      return desktopRead(input);
    case TOKEN_SUMMARY_OPERATION:
      if (typeof body.weeks !== 'number' || !Number.isInteger(body.weeks)
        || body.weeks < MIN_SUMMARY_WEEKS || body.weeks > MAX_SUMMARY_WEEKS) break;
      return { body: { operation, weeks: body.weeks, quotaHistoryFormat: QUOTA_HISTORY_FORMAT }, delay: 60_000 };
    case 'guiTerminalList':
      return { body: { operation, cwd: text(body.cwd) }, delay: 2000 };
    case 'guiTerminalSshMonitor':
      return { body: { operation, id: text(body.id, 256) }, delay: 1000 };
    case 'guiTerminalRead': {
      if (!Number.isSafeInteger(body.cursor) || Number(body.cursor) < 0) break;
      const terminal: Body = { operation, id: text(body.id, 256), cursor: body.cursor };
      if (body.token !== undefined) terminal.token = text(body.token, 256);
      if (body.viewport !== undefined) {
        const viewport = object(body.viewport);
        const { rows, cols } = object(viewport.size);
        if (![rows, cols].every(value => Number.isSafeInteger(value) && Number(value) > 0 && Number(value) <= 65535)) break;
        terminal.viewport = { id: text(viewport.id, 256), size: { rows, cols } };
      }
      return { body: terminal, terminal, delay: 100 };
    }
    case 'usageSummary':
      return { body: { operation, ...(body.threadId !== undefined && { threadId: text(body.threadId, 512) }) }, delay: 5000 };
    case CONVERSATION_METRICS_OPERATION:
      return { body: { operation, threadId: text(body.threadId, 512) }, delay: 2000 };
    case 'runningAgents':
      if (!Array.isArray(body.threadIds) || body.threadIds.length > 256) break;
      return { body: { operation, threadIds: body.threadIds.map(id => text(id, 512)) }, delay: 5000 };
    case 'guiTaskReview':
      if (body.action !== 'snapshot') break;
      return { body: { operation, action: 'snapshot', cwd: text(body.cwd) }, delay: 5000 };
    case PET_USAGE_READ:
      return { body: { operation }, delay: 0 };
    case 'guiGitSettings':
      if (body.autoMessage !== undefined) break;
      return { body: { operation }, delay: 2000 };
    case 'guiGitHistory':
      if (body.skip !== undefined && body.skip !== 0) break;
      return { body: { operation, cwd: text(body.cwd), skip: 0 }, delay: 5000 };
    case 'guiGitRepository':
    case 'guiGitChanges':
      return { body: { operation, cwd: text(body.cwd) }, delay: 5000 };
    case 'guiGitWorkspace': {
      const request = object(body.request);
      if (request.operation !== 'status') break;
      return { body: { operation, request: { operation: 'status', cwd: text(request.cwd) } }, delay: 10_000 };
    }
    case GIT_WORKFLOW: {
      const project = projectStatusWatch(body);
      if (project) return { body: project, delay: 0, gitJob: true };
      if (body.tool !== 'checks' || object(body.request).action !== 'snapshot') break;
      return { body: { operation, tool: 'checks', cwd: text(body.cwd), request: { action: 'snapshot' } }, delay: 5000 };
    }
  }
  throw new Error('Unsupported watch');
}

/** One instance per authenticated chat link. Never broadcast terminal data to other viewers. */
export class ToolUpdateHost {
  private readonly watches = new Map<string, () => void>();
  private readonly desktop: DesktopUpdateHost;
  constructor(private readonly read: (body: Body, official?: OfficialUsageCache) => Promise<unknown>,
    private readonly send: (event: Event) => Promise<void>,
    private readonly projectArchive?: ProjectObserver,
    private readonly projectTool?: ProjectToolObserver) {
    this.desktop = new DesktopUpdateHost(read, send);
  }

  handle(request: RpcRequest): RpcResponse | undefined {
    if (request.method !== 'request') return;
    const { operation, watchId, input } = (request.body ?? {}) as Body;
    if (operation === DESKTOP_OPERATION) return this.desktop.handle(request);
    if (operation !== TOOL_WATCH && operation !== TOOL_UNWATCH) return;
    const response: RpcResponse = { kind: 'response', id: request.id };
    try {
      if (typeof watchId !== 'string' || !/^[\w-]{1,80}$/.test(watchId)) throw new Error('Invalid watch');
      if (this.desktop.owns(watchId)) return this.desktop.handle(request);
      if (operation === TOOL_UNWATCH) {
        this.watches.get(watchId)?.();
        return { ...response, data: { watching: false } };
      }
      const active = this.watches.has(watchId);
      if (!active && this.watches.size + this.desktop.size >= MAX_WATCHES) throw new Error('Too many subscriptions');
      if ((input as Body | undefined)?.operation === DESKTOP_OPERATION) {
        if (active) throw new Error('Duplicate watch');
        return this.desktop.handle(request);
      }
      if (!active) {
        this.start(watchId, toolRead(input));
      }
      return { ...response, data: { watching: true } };
    } catch { return { ...response, data: { watching: false } }; }
  }

  private start(watchId: string, { body, delay, terminal, gitJob }: Read) {
    let active = true;
    const official: OfficialUsageCache | undefined = body.operation === TOKEN_SUMMARY_OPERATION ? {} : undefined;
    let changes: (() => void) | undefined;
    let requested = false;
    let reading = false;
    let previous: string | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      if (!active) return;
      active = false;
      changes?.();
      clearTimeout(timer);
      this.watches.delete(watchId);
    };
    this.watches.set(watchId, stop);
    if (gitJob) {
      changes = observeLatest<unknown>((receive, unavailable) => {
        if (body.operation === 'agentProjectForward') return this.projectTool?.(body, receive, unavailable);
        if (body.operation !== 'agentProjectUi') return watchLocalGuiTool(body, receive, unavailable);
        // A routed observer must pass the same device and account checks as a direct project RPC.
        let detach: (() => void) | undefined;
        void receiveProjectOperation(body).then(input => {
          if (active) detach = watchLocalGuiTool(input, receive, unavailable);
        }).catch(unavailable);
        return () => detach?.();
      }, params => this.send({ method: TOOL_EVENT, params: { watchId, ...params } }), stop, data => {
        const result = data as SyncResponse;
        return result.kind !== 'project' || result.reply.kind !== 'running';
      });
      return;
    }
    if (body.operation === 'toolDetails') {
      changes = observeLatest<{ item: Item }>((receive, unavailable) => watchLocalGuiTool(body, receive, unavailable),
        params => this.send({ method: TOOL_EVENT, params: { watchId, ...params } }), stop,
        snapshot => isItemFinished(snapshot.item.status));
      return;
    }
    if (body.operation === 'browserView') {
      changes = observeLatest((receive, unavailable) => watchLocalGuiTool(body, receive, unavailable), params =>
        this.send({ method: TOOL_EVENT, params: { watchId, ...params } }), stop);
      return;
    }
    if (body.operation === 'guiArchiveProgress' || (body.operation === 'agentProjectForward'
      && object(body.input).operation === 'guiArchiveProgress')) {
      changes = observeArchive(body, this.projectArchive, params =>
        this.send({ method: TOOL_EVENT, params: { watchId, ...params } }), stop);
      return;
    }
    if (body.operation === 'agentProjectForward') {
      changes = observeProjectTool(body, terminal, this.projectTool, params =>
        this.send({ method: TOOL_EVENT, params: { watchId, ...params } }), stop);
      return;
    }
    const sample = async () => {
      if (!active) return;
      reading = true;
      requested = false;
      let next = delay;
      try {
        const data = (await this.read(body, official)) ?? null;
        if (!active) return;
        if (requested) { reading = false; void sample(); return; }
        const serialized = JSON.stringify(data);
        if (serialized !== previous) {
          await this.send({ method: TOOL_EVENT, params: { watchId, data } });
          if (!active) return;
          previous = serialized;
        }
        if (terminal) {
          const result = object(data);
          if (!result.found || !Array.isArray(result.events) ||
              result.events.some(event => event?.type === 'exit')) { stop(); return; }
          terminal.cursor = result.cursor;
          if (result.events.length) next = 0;
        } else if (body.operation === 'guiCliStatus' && (data as { installing?: boolean })?.installing) next = 1000;
        else if (body.operation === ANDROID_DISPLAY && installingAdb((data as HostState)?.adbInstall)) next = 1000;
        else if (body.operation === TOKEN_SUMMARY_OPERATION) {
          const seconds = object(data).refreshSeconds;
          if (typeof seconds === 'number' && Number.isFinite(seconds)) next = Math.min(3600, Math.max(1, seconds)) * 1000;
        }
      } catch (error) {
        if (!active) return;
        if (terminal && (error instanceof Error ? error.message : error) !== PROJECT_UNAVAILABLE) {
          // A transient error must never abandon the shell or acknowledge unseen output.
          timer = setTimeout(() => { void sample(); }, 1000);
          return;
        }
        stop();
        await this.send({ method: TOOL_EVENT, params: { watchId, unavailable: true } }).catch(() => undefined);
        return;
      }
      reading = false;
      if (active && requested) void sample();
      else if (active && delay) timer = setTimeout(() => { void sample(); }, next);
    };
    const invalidate = () => {
      if (!active) return;
      if (reading) { requested = true; return; }
      clearTimeout(timer);
      void sample();
    };
    if (body.operation === PET_USAGE_READ) {
      // Changes come from the same account, provider and usage events as the local pet.
      // Taking periodic snapshots would reopen upstream credit and balance queries.
      void import('../taskPet/usageSource').then(({ desktopPetUsageSource }) => {
        if (!active) return;
        changes = desktopPetUsageSource.subscribe?.(invalidate);
        void sample();
      }).catch(() => {
        if (!active) return;
        stop();
        void this.send({ method: TOOL_EVENT, params: { watchId, unavailable: true } }).catch(() => undefined);
      });
      return;
    }
    if (official) {
      const detach = subscribeDirectory('official-usage', () => { official.current = undefined; invalidate(); });
      const reset = subscribeClientUpdate('reset', stop);
      changes = () => { detach(); reset(); };
    }
    void sample();
  }

  close() {
    this.desktop.close();
    for (const stop of this.watches.values()) stop();
  }
}

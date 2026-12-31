import type { GuiCloudIdentity } from '../../../../shared/conversation/remote/types';
import type { AccessMode } from '../../../../shared/conversation/types';
import type { ChatConnection, ConnectionEvents } from '../../../../shared/remote-chat/client/connection';
import { CHAT_PROTOCOL_VERSION } from '../../../../shared/remote-chat/handshake';
import { GuiToolUpdates, TOOL_EVENT } from '../../../../shared/remote-chat/toolUpdates';
import { GUI_CONVERSATION_TOOL_OPERATION, REMOTE_CUA_TOOL, type ConversationToolReply } from './conversationToolProtocol';
import { RemoteCuaClient, type ClaimDispatch } from './remoteCuaClient';

const UNAVAILABLE = 'REMOTE_CONVERSATION_UNAVAILABLE';
const UNSUPPORTED = 'REMOTE_CONVERSATION_UNSUPPORTED';
const UNKNOWN = 'REMOTE_CONVERSATION_UNKNOWN';
const TIMEOUT = 'REMOTE_CONVERSATION_TIMEOUT';

export interface ConversationToolCall {
  id: string;
  identity: GuiCloudIdentity;
  deviceId: string;
  expiresAt: number;
  params: { name: string; arguments?: unknown; inheritedAccess?: AccessMode; session?: string };
}

type Connection = Pick<ChatConnection, 'request' | 'start' | 'stop'>;
type Dial = (identity: GuiCloudIdentity, deviceId: string, events: ConnectionEvents) => Connection;

/** Concurrent calls to one account/device share its authenticated session and its connection slot. */
export class ToolPeer {
  readonly connection: Connection;
  readonly updates = new GuiToolUpdates(body => this.connection.request('request', body));
  readonly ready: Promise<void>;
  users = 0;
  private active = true;
  projects = false;
  projectWatches = false;
  conversationAccess = false;
  conversationAppendAccess = false;
  remoteCua = false;
  private readonly fail: (error: Error) => void;

  constructor(call: Pick<ConversationToolCall, 'identity' | 'deviceId'>, dial: Dial,
    disconnected?: () => void) {
    let connected!: () => void;
    let reject!: (error: Error) => void;
    const ready = new Promise<void>((resolve, fail) => { connected = resolve; reject = fail; });
    this.fail = reject;
    this.connection = dial(call.identity, call.deviceId, {
      ready: connected, mode: mode => { if (this.active && mode === 'offline') disconnected?.(); },
      event: raw => {
        const event = raw as { method?: string; params?: unknown } | null;
        if (this.active && event?.method === TOOL_EVENT) this.updates.receive(event.params);
      },
      error: message => {
        reject(new Error(message || UNAVAILABLE));
        if (this.active) disconnected?.();
      },
    });
    this.ready = ready.then(async () => {
      if (!this.active) throw new Error(UNAVAILABLE);
      const host = await this.connection.request<{
        conversationToolsV1?: boolean; agentProjectsV1?: boolean; guiToolWatchV1?: boolean; remoteCuaV1?: boolean;
        conversationAccessV1?: boolean; conversationAppendAccessV1?: boolean;
      }>('connect', {
        protocolVersion: CHAT_PROTOCOL_VERSION, conversationToolsOnly: true,
      });
      if (host?.conversationToolsV1 !== true) throw new Error(UNSUPPORTED);
      this.projects = host.agentProjectsV1 === true;
      this.projectWatches = this.projects && host.guiToolWatchV1 === true;
      this.conversationAccess = host.conversationAccessV1 === true;
      this.conversationAppendAccess = host.conversationAppendAccessV1 === true;
      this.remoteCua = host.remoteCuaV1 === true;
      if (this.active && this.projects) this.updates.setConnected(true);
    });
    this.connection.start();
  }

  close() {
    this.active = false;
    this.updates.setConnected(false);
    this.fail(new Error(UNAVAILABLE));
    this.connection.stop();
  }
}

export class ConversationToolClient {
  private readonly peers = new Map<string, ToolPeer>();
  private readonly desktop: RemoteCuaClient;
  private closed = false;
  constructor(private readonly dial: Dial, private readonly claimDispatch: ClaimDispatch) {
    this.desktop = new RemoteCuaClient((call, drop) => new ToolPeer(call, dial, drop), claimDispatch);
  }

  async request(call: ConversationToolCall): Promise<unknown> {
    if (this.closed) throw new Error(UNAVAILABLE);
    if (Date.now() >= call.expiresAt) throw new Error(TIMEOUT);
    if (call.params.name === REMOTE_CUA_TOOL) return this.desktop.request(call);
    const key = JSON.stringify([call.identity.baseUrl, call.identity.userId, call.deviceId]);
    const peer = this.peers.get(key) ?? new ToolPeer(call, this.dial);
    this.peers.set(key, peer);
    peer.users++;
    try { return await this.send(call, peer); }
    finally {
      if (--peer.users === 0 && this.peers.get(key) === peer) {
        this.peers.delete(key);
        peer.close();
      }
    }
  }

  private async send(call: ConversationToolCall, peer: ToolPeer) {
    const project = call.params.name === 'agent_project_call';
    const mutation = project || ['gui_create_conversation', 'gui_send_message'].includes(call.params.name);
    let submitted = false;
    let expired = false;
    let timer: ReturnType<typeof setTimeout>;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        expired = true;
        reject(new Error(submitted && mutation ? UNKNOWN : TIMEOUT));
      }, Math.max(0, call.expiresAt - Date.now()));
    });
    try {
      await Promise.race([peer.ready, deadline]);
      if (project && !peer.projects) throw new Error(UNSUPPORTED);
      // An older host would silently create a writable thread even for a read-only caller.
      if (call.params.inheritedAccess && call.params.inheritedAccess !== 'workspace-write'
        && !peer.conversationAccess) throw new Error(UNSUPPORTED);
      // Only the target can tell whether a send starts a new turn under a saved, stricter policy.
      if (call.params.name === 'gui_send_message' && !peer.conversationAppendAccess) throw new Error(UNSUPPORTED);
      if (this.closed || expired || Date.now() >= call.expiresAt) throw new Error(TIMEOUT);
      const claimed = await Promise.race([this.claimDispatch(call.id), deadline]);
      if (!claimed || this.closed) throw new Error(UNAVAILABLE);
      if (expired || Date.now() >= call.expiresAt) throw new Error(TIMEOUT);
      submitted = true;
      const result = await Promise.race([deadline, peer.connection.request<ConversationToolReply>('request', {
        operation: project ? 'agentProjectTool' : GUI_CONVERSATION_TOOL_OPERATION, params: call.params,
      })]).catch((error: unknown) => { throw mutation ? new Error(UNKNOWN) : error; });
      if (result?.ok === true && Object.hasOwn(result, 'value')) return result.value;
      if (result?.ok === false && typeof result.error === 'string') throw new Error(result.error);
      throw new Error(mutation ? UNKNOWN : UNAVAILABLE);
    } finally { clearTimeout(timer!); }
  }

  cancelDesktop(id: string) {
    this.desktop.cancel(id);
  }

  close() {
    this.closed = true;
    this.desktop.close();
    for (const peer of this.peers.values()) peer.close();
    this.peers.clear();
  }
}

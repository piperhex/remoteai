import { AGENT_DISCARD, AGENT_RESULT, object } from '../../../../shared/remote-chat/protocol';
import { isTicket, stageBody } from './agentCommandProtocol';
import type { ConversationToolCall, ToolPeer } from './conversationToolClient';
import { REMOTE_CUA_OPERATION, type ConversationToolReply } from './conversationToolProtocol';

const UNAVAILABLE = 'REMOTE_CONVERSATION_UNAVAILABLE';
const UNKNOWN = 'REMOTE_CONVERSATION_UNKNOWN';
const IDLE_MS = 120_000;
const MAX_PEERS = 8;

export type ClaimDispatch = (id: string, ticket?: string) => Promise<boolean>;
type Open = (call: ConversationToolCall, disconnected: () => void) => ToolPeer;
interface Link { peer: ToolPeer; pending?: string; idle?: ReturnType<typeof setTimeout> }

/** One MCP process, account and destination per link. Never move element tokens between desktops. */
export class RemoteCuaClient {
  private readonly links = new Map<string, Link>();
  constructor(private readonly open: Open, private readonly claim: ClaimDispatch) {}

  async request(call: ConversationToolCall) {
    if (!isTicket(call.params.session)) throw new Error(UNAVAILABLE);
    const key = JSON.stringify([call.identity.baseUrl, call.identity.userId, call.deviceId, call.params.session]);
    const link = this.links.get(key) ?? this.connect(call, key);
    if (link.pending) throw new Error('REMOTE_CUA_BUSY');
    clearTimeout(link.idle);
    link.pending = call.id;
    let keep = false;
    try {
      const result = await this.execute(call, link.peer, () => this.links.get(key) === link);
      keep = object(object(call.params.arguments).call).tool !== 'end_session';
      return result;
    } finally {
      link.pending = undefined;
      if (!keep) this.drop(key, link);
      else if (this.links.get(key) === link) link.idle = setTimeout(() => this.drop(key, link), IDLE_MS);
    }
  }

  private connect(call: ConversationToolCall, key: string): Link {
    if (this.links.size >= MAX_PEERS) throw new Error('REMOTE_CUA_BUSY');
    const link: Link = { peer: this.open(call, () => queueMicrotask(() => this.drop(key, link))) };
    this.links.set(key, link);
    return link;
  }

  private async execute(call: ConversationToolCall, peer: ToolPeer, active: () => boolean) {
    let submitted = false;
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(submitted ? UNKNOWN : UNAVAILABLE)),
        Math.max(0, call.expiresAt - Date.now()));
    });
    const live = () => active() && Date.now() < call.expiresAt;
    try {
      await Promise.race([peer.ready, timeout]);
      if (!peer.remoteCua) throw new Error('REMOTE_CONVERSATION_UNSUPPORTED');
      if (!live()) throw new Error(UNAVAILABLE);
      const input = stageBody('request', { operation: REMOTE_CUA_OPERATION, request: call.params.arguments });
      const staged = await Promise.race([peer.connection.request<{ ticket: string }>('request', input), timeout]);
      const ticket = staged?.ticket;
      if (!isTicket(ticket) || !live()) throw new Error(UNAVAILABLE);
      submitted = true;
      try {
        const accepted = await Promise.race([this.claim(call.id, ticket), timeout]);
        if (!accepted) throw new Error(UNAVAILABLE);
      } catch (error) {
        // A missing receipt can mean the action already ran. Discarding never replays it.
        if (live()) void peer.connection.request('request', { operation: AGENT_DISCARD, ticket }).catch(() => {
          // Dropping the connection also discards any unclaimed ticket at the host.
        });
        const code = error instanceof Error ? error.message : error;
        throw new Error(code === 'REMOTE_CUA_BUSY' || code === UNAVAILABLE ? code : UNKNOWN);
      }
      if (!live()) throw new Error(UNKNOWN);
      const reply = await Promise.race([peer.connection.request<ConversationToolReply>('request', {
        operation: AGENT_RESULT, ticket, agentOperation: REMOTE_CUA_OPERATION,
      }), timeout]).catch(() => { throw new Error(UNKNOWN); });
      if (!live()) throw new Error(UNKNOWN);
      if (reply?.ok === true && Object.hasOwn(reply, 'value')) return reply.value;
      throw new Error(reply?.ok === false && typeof reply.error === 'string' ? reply.error : UNKNOWN);
    } catch (error) {
      if (submitted || (error instanceof Error && error.message === 'REMOTE_CONVERSATION_UNSUPPORTED')) throw error;
      throw new Error(UNAVAILABLE);
    } finally { clearTimeout(timer!); }
  }

  private drop(key: string, link: Link) {
    if (this.links.get(key) !== link) return;
    this.links.delete(key);
    clearTimeout(link.idle);
    link.peer.close();
  }

  cancel(id: string) {
    for (const [key, link] of this.links) {
      if (link.pending === id) this.drop(key, link);
    }
  }

  close() {
    for (const [key, link] of this.links) this.drop(key, link);
  }
}

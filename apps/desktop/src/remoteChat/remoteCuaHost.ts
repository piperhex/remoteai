import { randomUUID } from '../../../../shared/crypto/randomUUID';
import { object, type RpcRequest } from '../../../../shared/remote-chat/protocol';
import { invoke } from '../api/backend';
import type { AgentCommandHost } from './agentCommandHost';
import { AGENT_UNCONFIRMED } from './agentCommandProtocol';
import type { ConversationToolReply } from './conversationToolProtocol';

interface Session { id?: string }

/** Only a negotiated tools connection can stage a desktop operation. The native ticket fires it once. */
export class RemoteCuaHost {
  private readonly sessions = new Map<string, Session>();
  constructor(private readonly commands: AgentCommandHost) {}

  connect(owner: string) {
    if (!this.sessions.has(owner)) this.sessions.set(owner, {});
  }

  stage(request: RpcRequest, owner: string) {
    const session = this.sessions.get(owner);
    const body = object(request.body);
    if (!session || body.agentMethod !== 'request') throw new Error(AGENT_UNCONFIRMED);
    const id = session.id ??= randomUUID();
    return this.commands.stage(request, {
      owner, current: () => this.sessions.get(owner) === session,
      dispatch: original => invoke<unknown>('remote_cua_tool', { owner: id, request: object(original.body).request })
        .then((value): ConversationToolReply => ({ ok: true, value }),
          (error: unknown): ConversationToolReply => ({ ok: false,
            error: typeof error === 'string' ? error : 'REMOTE_CONVERSATION_UNKNOWN' })),
    });
  }

  release(owner?: string) {
    for (const [key, session] of this.sessions) {
      if (owner !== undefined && owner !== key) continue;
      this.sessions.delete(key);
      if (session.id) void invoke('remote_cua_close', { owner: session.id }).catch(() => {
        // The native idle deadline also reaps the worker if its renderer has gone away.
      });
    }
  }
}

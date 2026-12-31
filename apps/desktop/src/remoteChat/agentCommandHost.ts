import { Channel, invoke } from '@tauri-apps/api/core';
import type { RpcRequest } from '../../../../shared/remote-chat/protocol';
import { AGENT_UNCONFIRMED, isTicket, stagedRequest } from './agentCommandProtocol';

const STAGE_TIMEOUT_MS = 30_000;
const RESULT_TIMEOUT_MS = 90_000;
const EXECUTION_TIMEOUT_MS = 6 * 60_000;
const MAX_PENDING = 32;
type Pending = {
  owner: string;
  started: boolean;
  reading: boolean;
  result: Promise<unknown>;
  cancel: () => void;
  timer: ReturnType<typeof setTimeout>;
};

type Action = {
  owner: string;
  current: () => boolean;
  dispatch: (request: RpcRequest) => Promise<unknown>;
};

function discardNative(ticket: string) {
  void invoke('agent_hub_discard_command', { ticket }).catch(() => {
    // Native registrations also expire and the renderer no longer holds the action.
  });
}

/** Staging and reading never execute an action. Only the native Remote Command callback can start it. */
export class AgentCommandHost {
  private readonly pending = new Map<string, Pending>();

  async stage(request: RpcRequest, action: Action) {
    const original = stagedRequest(request);
    if (this.pending.size >= MAX_PENDING) throw new Error('client.remoteCommand.busy');
    const dispatch = new Channel<string>();
    const ticket = await invoke<string>('agent_hub_stage_command', { dispatch });
    if (!isTicket(ticket)) throw new Error(AGENT_UNCONFIRMED);
    if (!action.current() || this.pending.size >= MAX_PENDING) {
      discardNative(ticket);
      throw new Error(AGENT_UNCONFIRMED);
    }
    let complete!: (value: unknown) => void;
    let fail!: (reason: unknown) => void;
    const result = new Promise<unknown>((resolve, reject) => {
      complete = resolve;
      fail = reject;
    });
    // A failed operation can finish before its owner asks for the reply.
    void result.catch(() => undefined);
    const expire = () => this.discard(ticket, action.owner);
    const entry: Pending = { owner: action.owner, started: false, reading: false, result,
      cancel: () => fail(new Error(AGENT_UNCONFIRMED)),
      timer: setTimeout(expire, STAGE_TIMEOUT_MS) };
    this.pending.set(ticket, entry);
    dispatch.onmessage = id => {
      if (id !== ticket || entry.started || this.pending.get(ticket) !== entry) return;
      if (!action.current()) return expire();
      entry.started = true;
      clearTimeout(entry.timer);
      entry.timer = setTimeout(expire, entry.reading ? EXECUTION_TIMEOUT_MS : RESULT_TIMEOUT_MS);
      void action.dispatch(original).then(complete, fail);
    };
    return { ticket };
  }

  async read(ticket: unknown, owner: string) {
    const entry = isTicket(ticket) && this.pending.get(ticket);
    if (!entry || entry.owner !== owner) throw new Error(AGENT_UNCONFIRMED);
    // A reader may arrive before the native callback. Allow the longest RPC without extending the staging lease.
    entry.reading = true;
    if (entry.started) {
      clearTimeout(entry.timer);
      entry.timer = setTimeout(() => this.discard(ticket, owner), EXECUTION_TIMEOUT_MS);
    }
    try { return await entry.result; }
    finally { this.discard(ticket, owner); }
  }

  discard(ticket: unknown, owner: string) {
    if (!isTicket(ticket)) return;
    const entry = this.pending.get(ticket);
    if (!entry || entry.owner !== owner) return;
    this.pending.delete(ticket);
    clearTimeout(entry.timer);
    entry.cancel();
    if (!entry.started) discardNative(ticket);
  }

  release(owner?: string) {
    for (const [ticket, entry] of this.pending) {
      if (owner === undefined || owner === entry.owner) this.discard(ticket, entry.owner);
    }
  }
}

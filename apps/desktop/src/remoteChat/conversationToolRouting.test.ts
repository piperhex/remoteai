// @vitest-environment jsdom
import { AsyncLocalStorage } from 'node:async_hooks';
import { afterEach, expect, it, vi } from 'vitest';
import { guiApi } from '../../../../shared/conversation/api';
import type { RpcRequest } from '../../../../shared/remote-chat/protocol';
import { ChatRpc } from '../../../../shared/remote-chat/rpc';
import { invoke } from '../api/backend';
import { ConversationToolClient } from './conversationToolClient';
import { hotLinkHarness } from './hotLinkHarness';
import { ChatOperations } from './operations';

vi.mock('../api/backend', async importOriginal => ({
  ...await importOriginal<typeof import('../api/backend')>(), invoke: vi.fn(),
}));
vi.mock('../../../../shared/conversation/api', () => ({ guiApi: { connect: vi.fn() } }));
afterEach(() => vi.clearAllMocks());

// Simulate two independent native GUI engines behind the actual remote chat handlers.
const hostScope = new AsyncLocalStorage<DesktopFixture>();
class DesktopFixture {
  readonly operations = new ChatOperations();
  readonly messages: string[] = [];
  private readonly receipts = new Map<string, object>();
  active = false;
  loseNextReply = false;

  constructor(readonly computer: string) {}

  invoke(name: string, args: Record<string, string>) {
    const threadId = 'shared-thread-id';
    if (name === 'gui_list_running_conversations') {
      return { conversations: this.active ? [{ threadId, name: this.computer }] : [] };
    }
    if (name === 'gui_read_conversation') {
      return { threadId, status: { type: this.active ? 'active' : 'idle' },
        messages: this.messages.map(text => ({ role: 'user', text })) };
    }
    if (name !== 'gui_create_conversation' && name !== 'gui_send_message') throw new Error('unexpected operation');
    const previous = this.receipts.get(args.requestId);
    if (previous) return previous;
    const status = this.active ? 'steered' : 'sent';
    this.messages.push(args.message);
    this.active = true;
    const receipt = { requestId: args.requestId, threadId, turnId: `${this.computer}-turn`, status };
    this.receipts.set(args.requestId, receipt);
    return receipt;
  }
}

function pairedDesktops(desktops: DesktopFixture[]) {
  vi.mocked(guiApi.connect).mockResolvedValue([]);
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command !== 'codex_gui_conversation_tool') throw new Error(`unexpected native call: ${command}`);
    const { params } = args as { params: { name: string; arguments: Record<string, string> } };
    const host = hostScope.getStore();
    if (!host) throw new Error('attempted local fallback');
    return host.invoke(params.name, params.arguments);
  });
  const identity = { baseUrl: 'https://example.test', userId: 'test-user' };
  const client = new ConversationToolClient((account, deviceId, events) => {
    expect(account).toEqual(identity);
    const target = desktops.find(desktop => desktop.computer === deviceId);
    if (!target) throw new Error('offline');
    const owner = crypto.randomUUID();
    const pair = hotLinkHarness({ startOnRelay: true, onMessage: (side, message) => {
      if (side === 'phone') { rpc.receive(message); return; }
      if (message.kind !== 'request') throw new Error('expected RPC request');
      void hostScope.run(target, async () => {
        const result = await target.operations.execute(message, 'relay', owner);
        if (target.loseNextReply && message.method === 'request') {
          target.loseNextReply = false;
          rpc.close();
        } else await pair.links.pc.send(result);
      });
    } });
    const rpc = new ChatRpc({ prefix: owner, send: message => pair.links.phone.send(message), event: events.event });
    return {
      start: () => { pair.restoreRelay(); events.ready(); },
      request: <T>(method: RpcRequest['method'], body?: unknown) => rpc.request<T>(method, body),
      stop: () => { rpc.close(); pair.close(); },
    };
  }, async () => true);
  return {
    request: (deviceId: string, name: string, args: Record<string, string> = {}) => client.request({
      id: crypto.randomUUID(), identity, deviceId, params: { name, arguments: args }, expiresAt: Date.now() + 10_000,
    }),
    close: () => { client.close(); for (const desktop of desktops) desktop.operations.release(); },
  };
}

it('isolates simultaneous calls and retries across computers with identical thread and request IDs', async () => {
  const office = new DesktopFixture('office'), laptop = new DesktopFixture('laptop');
  const desktops = [office, laptop];
  const { request, close } = pairedDesktops(desktops);
  const thread = { threadId: 'shared-thread-id' };
  const create = { requestId: 'new-chat', message: 'office task' };
  try {
    office.loseNextReply = true;
    const [lost, accepted] = await Promise.allSettled([
      request('office', 'gui_create_conversation', create),
      request('laptop', 'gui_create_conversation', { ...create, message: 'laptop task' }),
    ]);
    expect(lost).toMatchObject({ status: 'rejected', reason: new Error('REMOTE_CONVERSATION_UNKNOWN') });
    expect(accepted).toMatchObject({ status: 'fulfilled', value: { turnId: 'laptop-turn', status: 'sent' } });
    await expect(request('office', 'gui_create_conversation', create)).resolves.toMatchObject({
      turnId: 'office-turn', status: 'sent',
    });
    laptop.active = false;
    const lists = await Promise.all(desktops.map(host => request(host.computer, 'gui_list_running_conversations')));
    expect(lists).toEqual([{ conversations: [{ ...thread, name: 'office' }] }, { conversations: [] }]);
    const follow = { ...thread, requestId: 'follow-up', message: 'check progress' };
    const replies = await Promise.all(desktops.map(host => request(host.computer, 'gui_send_message', follow)));
    expect(replies).toMatchObject([
      { status: 'steered', turnId: 'office-turn' }, { status: 'sent', turnId: 'laptop-turn' },
    ]);
    const reads = await Promise.all(desktops.map(host => request(host.computer, 'gui_read_conversation', thread)));
    expect(reads).toMatchObject([
      { status: { type: 'active' }, messages: [{ text: 'office task' }, { text: 'check progress' }] },
      { status: { type: 'active' }, messages: [{ text: 'laptop task' }, { text: 'check progress' }] },
    ]);
    const calls = vi.mocked(invoke).mock.calls.length;
    await expect(request('offline', 'gui_create_conversation', create)).rejects.toThrow('offline');
    expect(vi.mocked(invoke).mock.calls).toHaveLength(calls);
  } finally { close(); }
});

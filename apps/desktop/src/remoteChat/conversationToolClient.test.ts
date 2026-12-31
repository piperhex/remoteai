import { afterEach, expect, it, vi } from 'vitest';
import type { ConnectionEvents } from '../../../../shared/remote-chat/client/connection';
import { ConversationToolClient, type ConversationToolCall } from './conversationToolClient';

const identity = { userId: 'account', baseUrl: 'https://example.test' };
function call(name = 'gui_create_conversation', deviceId = 'second-pc'): ConversationToolCall {
  return { id: 'ipc-only', identity, deviceId, expiresAt: Date.now() + 160_000,
    params: { name, arguments: { requestId: 'send-once' } } };
}

function fixture(handle: (method: string, body: unknown) => Promise<unknown>) {
  const links: { events: ConnectionEvents; stop: ReturnType<typeof vi.fn> }[] = [];
  const request = vi.fn(handle);
  const dial = vi.fn((_identity, _device, events: ConnectionEvents) => {
    const stop = vi.fn();
    links.push({ events, stop });
    return { start: vi.fn(), stop,
      request: <T,>(method: string, body?: unknown) => request(method, body) as Promise<T> };
  });
  const claim = vi.fn(async (_id: string) => true);
  return { links, dial, request, claim, client: new ConversationToolClient(dial, claim) };
}

afterEach(() => vi.useRealTimers());

it.each(['read-only', 'danger-full-access'] as const)('requires support before sending %s to another PC', async access => {
  const job = call();
  job.params.inheritedAccess = access;
  const old = fixture(async () => ({ conversationToolsV1: true }));
  const rejected = old.client.request(job);
  old.links[0].events.ready();
  await expect(rejected).rejects.toThrow('REMOTE_CONVERSATION_UNSUPPORTED');
  expect(old.claim).not.toHaveBeenCalled();
  const current = fixture(async method => method === 'connect'
    ? { conversationToolsV1: true, conversationAccessV1: true } : { ok: true, value: 'sent' });
  const sent = current.client.request(job);
  current.links[0].events.ready();
  await expect(sent).resolves.toBe('sent');
  expect(current.request).toHaveBeenLastCalledWith('request', { operation: 'guiConversationTool', params: job.params });
});

it.each([
  { conversationToolsV1: true },
  { conversationToolsV1: true, conversationAccessV1: true },
  { conversationToolsV1: true, conversationAccessV1: true, conversationAppendAccessV1: 'true' },
])('does not submit an append to an older host with %j', async capabilities => {
  const old = fixture(async () => capabilities);
  const job = call('gui_send_message');
  job.params.arguments = { requestId: 'follow-up', threadId: 'child', message: 'hello' };
  const result = old.client.request(job);
  old.links[0].events.ready();
  await expect(result).rejects.toThrow('REMOTE_CONVERSATION_UNSUPPORTED');
  expect(old.claim).not.toHaveBeenCalled();
  expect(old.request).toHaveBeenCalledExactlyOnceWith('connect', { protocolVersion: 1, conversationToolsOnly: true });
  expect(old.links[0].stop).toHaveBeenCalledOnce();
});

it('submits an append without caller permissions when the target enforces its saved access', async () => {
  const job = call('gui_send_message');
  const args = { requestId: 'follow-up', threadId: 'child', message: 'hello' };
  job.params.arguments = args;
  const receipt = { status: 'sent', threadId: 'child', turnId: 'next', requestId: args.requestId };
  const host = fixture(async method => method === 'connect'
    ? { conversationToolsV1: true, conversationAccessV1: true, conversationAppendAccessV1: true }
    : { ok: true, value: receipt });
  const result = host.client.request(job);
  host.links[0].events.ready();
  await expect(result).resolves.toEqual(receipt);
  expect(host.claim).toHaveBeenCalledExactlyOnceWith(job.id);
  expect(host.request).toHaveBeenLastCalledWith('request', {
    operation: 'guiConversationTool', params: { name: 'gui_send_message', arguments: args },
  });
});

it('can read a legacy host on the same connection as a rejected append', async () => {
  const host = fixture(async method => method === 'connect'
    ? { conversationToolsV1: true, conversationAccessV1: true }
    : { ok: true, value: { threadId: 'child' } });
  const read = call('gui_read_conversation');
  read.params.arguments = { threadId: 'child' };
  const append = call('gui_send_message');
  append.id = 'follow-up';
  append.params.arguments = { requestId: 'follow-up', threadId: 'child', message: 'hello' };
  const reading = host.client.request(read);
  const rejected = expect(host.client.request(append)).rejects.toThrow('REMOTE_CONVERSATION_UNSUPPORTED');
  host.links[0].events.ready();
  await Promise.all([rejected, expect(reading).resolves.toEqual({ threadId: 'child' })]);
  expect(host.dial).toHaveBeenCalledOnce();
  expect(host.claim).toHaveBeenCalledExactlyOnceWith(read.id);
  expect(host.request).toHaveBeenCalledTimes(2);
  expect(host.request).toHaveBeenLastCalledWith('request', { operation: 'guiConversationTool', params: read.params });
});

it('uses the selected computer, shares concurrent setup, and forwards each call and receipt once', async () => {
  const receipt = { status: 'sent', threadId: 'remote-thread', turnId: 'remote-turn' };
  const { client, dial, links, request } = fixture(async method =>
    method === 'connect' ? { conversationToolsV1: true } : { ok: true, value: receipt });
  const first = call();
  first.params.inheritedAccess = 'workspace-write';
  const second = call('gui_list_running_conversations');
  const writes = Promise.all([client.request(first), client.request(second)]);
  expect(dial).toHaveBeenCalledTimes(1);
  expect(dial).toHaveBeenCalledWith(identity, 'second-pc', expect.anything());
  expect(request).not.toHaveBeenCalled();
  links[0].events.ready();
  links[0].events.ready();
  await expect(writes).resolves.toEqual([receipt, receipt]);
  expect(request.mock.calls).toEqual([
    ['connect', { protocolVersion: 1, conversationToolsOnly: true }],
    ['request', { operation: 'guiConversationTool', params: first.params }],
    ['request', { operation: 'guiConversationTool', params: second.params }],
  ]);
  expect(links[0].stop).toHaveBeenCalledOnce();
});

it('isolates hosts and accounts even when device IDs coincide', async () => {
  const { client, links, request } = fixture(async () => ({}));
  const a = call();
  const b = { ...a, identity: { ...identity, userId: 'other' } };
  const calls = [a, b, call('gui_read_conversation', 'third-pc')].map(value => client.request(value));
  expect(links).toHaveLength(3);
  for (const { events } of links) events.ready();
  await Promise.all(calls.map(result => expect(result).rejects.toThrow('REMOTE_CONVERSATION_UNSUPPORTED')));
  expect(request.mock.calls.every(([method]) => method === 'connect')).toBe(true);
});

it('never starts a late mutation after the deadline, including on delayed ready', async () => {
  vi.useFakeTimers();
  const { client, links, request } = fixture(async () => ({ conversationToolsV1: true }));
  const result = expect(client.request({ ...call(), expiresAt: Date.now() + 10 })).rejects.toThrow('TIMEOUT');
  await vi.advanceTimersByTimeAsync(11);
  links[0].events.ready();
  await result;
  expect(request).not.toHaveBeenCalled();
  expect(links[0].stop).toHaveBeenCalledOnce();
});

it('keeps an uncertain send distinct from a host rejection', async () => {
  const responses = [new Error('link lost'), { ok: false, error: 'invalid remote project directory' },
    { ok: true, value: { status: 'unknown', threadId: 'target-thread' } }];
  const { client, links } = fixture(async method => {
    if (method === 'connect') return { conversationToolsV1: true };
    const value = responses.shift();
    if (value instanceof Error) throw value;
    return value;
  });
  const first = client.request(call());
  links[0].events.ready();
  await expect(first).rejects.toThrow('REMOTE_CONVERSATION_UNKNOWN');
  const second = client.request(call());
  links[1].events.ready();
  await expect(second).rejects.toThrow('invalid remote project directory');
  const third = client.request(call());
  links[2].events.ready();
  await expect(third).resolves.toEqual({ status: 'unknown', threadId: 'target-thread' });
});

it('rejects an offline or changed identity before sending, without falling back to the local host', async () => {
  const { client, links, request } = fixture(async () => ({}));
  const result = client.request(call());
  links[0].events.error('Host identity mismatch');
  await expect(result).rejects.toThrow('Host identity mismatch');
  expect(request).not.toHaveBeenCalled();
});

it('drops a late request if the native caller has expired or replaced the renderer', async () => {
  const { client, claim, links, request } = fixture(async () => ({ conversationToolsV1: true }));
  claim.mockResolvedValue(false);
  const result = client.request(call());
  links[0].events.ready();
  await expect(result).rejects.toThrow('REMOTE_CONVERSATION_UNAVAILABLE');
  expect(claim).toHaveBeenCalledExactlyOnceWith('ipc-only');
  expect(request).toHaveBeenCalledOnce();
});

it('requires a negotiated project channel before claiming a native tool call', async () => {
  const { client, links, request, claim } = fixture(async () => ({ conversationToolsV1: true }));
  const result = client.request(call('agent_project_call'));
  links[0].events.ready();
  await expect(result).rejects.toThrow('REMOTE_CONVERSATION_UNSUPPORTED');
  expect(claim).not.toHaveBeenCalled();
  expect(request).toHaveBeenCalledOnce();
  expect(links[0].stop).toHaveBeenCalledOnce();
});

it('reports a lost project write receipt as unknown and never resubmits on a later ready event', async () => {
  const { client, links, request, claim } = fixture(async method => {
    if (method === 'connect') return { conversationToolsV1: true, agentProjectsV1: true };
    throw new Error('disconnected');
  });
  const edit = call('agent_project_call');
  edit.params.arguments = { name: 'project_edit', arguments: { path: 'note.txt', text: 'new' } };
  const result = client.request(edit);
  links[0].events.ready();
  await expect(result).rejects.toThrow('REMOTE_CONVERSATION_UNKNOWN');
  links[0].events.ready();
  expect(claim).toHaveBeenCalledExactlyOnceWith(edit.id);
  expect(request.mock.calls).toEqual([
    ['connect', { protocolVersion: 1, conversationToolsOnly: true }],
    ['request', { operation: 'agentProjectTool', params: edit.params }],
  ]);
  expect(links[0].stop).toHaveBeenCalledOnce();
});

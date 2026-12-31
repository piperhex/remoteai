// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { invoke as native, type Channel } from '@tauri-apps/api/core';
import { guiApi } from '../../../../shared/conversation/api';
import { AGENT_DISCARD, AGENT_RESULT, AGENT_STAGE, object, type RpcRequest } from '../../../../shared/remote-chat/protocol';
import { ChatRpc } from '../../../../shared/remote-chat/rpc';
import { invoke } from '../api/backend';
import { stageBody } from './agentCommandProtocol';
import { ConversationToolClient, type ConversationToolCall } from './conversationToolClient';
import { REMOTE_CUA_OPERATION } from './conversationToolProtocol';
import { hotLinkHarness } from './hotLinkHarness';
import { ChatOperations } from './operations';

vi.mock('@tauri-apps/api/core', async importOriginal => ({
  ...await importOriginal<object>(), invoke: vi.fn(), Channel: class { onmessage = () => {}; },
}));
vi.mock('../api/backend', async importOriginal => ({ ...await importOriginal<object>(), invoke: vi.fn() }));
vi.mock('../../../../shared/conversation/api', () => ({ guiApi: { connect: vi.fn(), request: vi.fn() } }));

const identity = { baseUrl: 'https://cloud.test', userId: 'owner' };
const deviceId = 'df73d734-9cda-43ba-9e27-9d496af3fd05';
const session = '64a110ba-c09c-4f74-b276-2a0f2d2260aa';
const png = { type: 'image', mimeType: 'image/png', data: 'iVBOR'.repeat(20_000) };
const snapshot = { content: [png], structuredContent: { snapshot_id: 'screen', capture_id: 'frame' } };
const clicked = { content: [{ type: 'text', text: 'ok' }] };

function call(tool: string, args = {}, pc = deviceId): ConversationToolCall {
  return { id: crypto.randomUUID(), identity, deviceId: pc, expiresAt: Date.now() + 120_000,
    params: { name: 'remote_cua', session, arguments: { identity, call: { deviceId: pc, tool, arguments: args } } } };
}

afterEach(() => { vi.resetAllMocks(); vi.useRealTimers(); });

function harness(mode: 'relay' | 'direct') {
  const tickets = new Map<string, Channel<string>>();
  const host = new ChatOperations();
  const seen: { owner: string; tool: string; deviceId: string }[] = [];
  const frames: RpcRequest[] = [];
  let loseResult = false;
  vi.mocked(native).mockImplementation(async (method, args) => {
    if (method === 'agent_hub_discard_command') return;
    if (method !== 'agent_hub_stage_command') throw new Error('Unexpected command');
    const ticket = crypto.randomUUID();
    tickets.set(ticket, (args as { dispatch: Channel<string> }).dispatch);
    return ticket;
  });
  vi.mocked(invoke).mockImplementation(async (method, args) => {
    if (method === 'remote_cua_close') return;
    if (method !== 'remote_cua_tool') throw new Error('Unexpected local fallback');
    const input = args as { owner: string; request: { identity: unknown; call: { tool: string; deviceId: string } } };
    expect(input.request.identity).toEqual(identity);
    const { tool, deviceId } = input.request.call;
    seen.push({ owner: input.owner, tool, deviceId });
    return { deviceId, result: tool === 'get_window_state' ? snapshot : clicked };
  });
  const claim = vi.fn(async (_id: string, ticket?: string) => {
    if (!ticket || !tickets.has(ticket)) throw new Error('Invalid ticket');
    const task = tickets.get(ticket)!;
    tickets.delete(ticket);
    task.onmessage(ticket);
    task.onmessage(ticket); // Even a duplicate native callback must never replay an input.
    return true;
  });
  const client = new ConversationToolClient((account, device, events) => {
    expect(account).toEqual(identity);
    const owner = crypto.randomUUID();
    const pair = hotLinkHarness({ startOnRelay: mode === 'relay', deferDirect: mode === 'relay',
      onMessage: (side, message) => {
        if (side === 'phone') { rpc.receive(message); return; }
        if (message.kind !== 'request') throw new Error('Expected a request');
        frames.push(message);
        const body = object(message.body);
        if (body.operation === AGENT_STAGE) expect(object(object(body.request).call).deviceId).toBe(device);
        const original = host.execute(message, mode, owner);
        // A path change reuses the RPC id, including when the first receipt hasn't arrived.
        expect(host.execute(message, mode, owner)).toBe(original);
        void original.then(result => {
          if (loseResult && body.operation === AGENT_RESULT) { rpc.close(); return; }
          return pair.links.pc.send(result);
        });
      } });
    const rpc = new ChatRpc({ prefix: owner, event: events.event, send: message => pair.links.phone.send(message) });
    return {
      start() { if (mode === 'relay') pair.restoreRelay(); events.ready(); },
      request: <T,>(method: RpcRequest['method'], body?: unknown) => rpc.request<T>(method, body),
      stop() { host.release(owner); rpc.close(); pair.close(); },
    };
  }, claim);
  return { client, seen, frames, claim, lose: () => { loseResult = true; },
    close: () => { client.close(); host.release(); } };
}

it.each(['direct', 'relay'] as const)('preserves image blocks and scoped input over %s, including retries', async mode => {
  const h = harness(mode);
  try {
    const inspect = call('get_window_state', { pid: 101, window_id: 22 });
    await expect(h.client.request(inspect)).resolves.toEqual({ deviceId, result: snapshot });
    const act = call('run_steps', { pid: 101, window_id: 22, steps: [{ tool: 'click', args: { element_token: 'screen:1' } }],
      observe: { include_screenshot: true } });
    await expect(h.client.request(act)).resolves.toEqual({ deviceId, result: clicked });
    await h.client.request(call('end_session'));
    expect(h.seen.map(entry => entry.tool)).toEqual(['get_window_state', 'run_steps', 'end_session']);
    expect(new Set(h.seen.map(entry => entry.owner)).size).toBe(1);
    expect(h.frames.map(frame => object(frame.body).operation))
      .toEqual([undefined, AGENT_STAGE, AGENT_RESULT, AGENT_STAGE, AGENT_RESULT, AGENT_STAGE, AGENT_RESULT]);
    expect(h.claim).toHaveBeenCalledTimes(3);
    expect(invoke).toHaveBeenCalledWith('remote_cua_close', { owner: h.seen[0].owner });
    expect(guiApi.connect).not.toHaveBeenCalled();
    expect(guiApi.request).not.toHaveBeenCalled();
  } finally { h.close(); }
});

it('never repeats an input after losing its result', async () => {
  const h = harness('relay');
  try {
    await h.client.request(call('get_window_state'));
    h.lose();
    await expect(h.client.request(call('type_text', { text: 'Hello' }))).rejects.toThrow('REMOTE_CONVERSATION_UNKNOWN');
    expect(h.seen.map(entry => entry.tool)).toEqual(['get_window_state', 'type_text']);
    expect(h.claim).toHaveBeenCalledTimes(2);
  } finally { h.close(); }
});

it('isolates different MCP sessions and devices, rejecting concurrent input in the same session', async () => {
  const h = harness('relay');
  try {
    const other = call('list_apps');
    other.params.session = crypto.randomUUID();
    const second = crypto.randomUUID();
    const first = h.client.request(call('get_window_state'));
    await expect(h.client.request(call('click'))).rejects.toThrow('REMOTE_CUA_BUSY');
    await Promise.all([first, h.client.request(other), h.client.request(call('list_apps', {}, second))]);
    expect(new Set(h.seen.map(item => item.owner)).size).toBe(3);
    expect(h.seen.some(item => item.deviceId === second)).toBe(true);
  } finally { h.close(); }
});

it('requires a tools handshake and a one-use ticket even on a connected desktop', async () => {
  const host = new ChatOperations();
  const body = { operation: REMOTE_CUA_OPERATION, request: call('list_apps').params.arguments };
  const send = (id: string, body: unknown, method: RpcRequest['method'] = 'request') =>
    host.execute({ kind: 'request', id, method, body });
  try {
    expect((await send('early', stageBody('request', body))).error).toBeTruthy();
    await send('setup', { conversationToolsOnly: true, protocolVersion: 1 }, 'connect');
    expect((await send('direct', body)).error).toBeTruthy();
    expect((await send('spoofed', { ...stageBody('request', body), agentMethod: 'respond' })).error).toBeTruthy();
    expect(invoke).not.toHaveBeenCalled();
    expect(native).not.toHaveBeenCalled();
  } finally { host.release(); }
});

it('rejects older hosts before staging or claiming any operation', async () => {
  const request = vi.fn(async () => ({ conversationToolsV1: true, agentProjectsV1: true }));
  const claim = vi.fn(async () => true);
  const client = new ConversationToolClient((_identity, _device, events) => ({
    start: events.ready, stop: vi.fn(), request: <T,>() => request() as Promise<T>,
  }), claim);
  await expect(client.request(call('list_apps'))).rejects.toThrow('REMOTE_CONVERSATION_UNSUPPORTED');
  expect(request).toHaveBeenCalledOnce();
  expect(claim).not.toHaveBeenCalled();
  client.close();
});

it('closes only the revoked peer, and never claims a ticket that arrived after cancellation', async () => {
  const ticket = crypto.randomUUID();
  let staged!: (value: { ticket: string }) => void;
  const late = new Promise<{ ticket: string }>(resolve => { staged = resolve; });
  const stop = vi.fn();
  const claim = vi.fn(async () => true);
  const request = vi.fn(async (method: string) => method === 'connect'
    ? { conversationToolsV1: true, remoteCuaV1: true } : late);
  const client = new ConversationToolClient((_identity, _device, events) => ({
    start: events.ready, stop, request: <T,>(method: string) => request(method) as Promise<T>,
  }), claim);
  const action = call('click');
  const pending = client.request(action);
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  client.cancelDesktop(crypto.randomUUID());
  expect(stop).not.toHaveBeenCalled();
  client.cancelDesktop(action.id);
  expect(stop).toHaveBeenCalledOnce();
  staged({ ticket });
  await expect(pending).rejects.toThrow('REMOTE_CONVERSATION_UNAVAILABLE');
  expect(claim).not.toHaveBeenCalled();
  client.close();
});

it('discards an unclaimed ticket without asking for results or executing a desktop action', async () => {
  const h = harness('direct');
  try {
    h.claim.mockResolvedValueOnce(false);
    await expect(h.client.request(call('list_apps'))).rejects.toThrow('REMOTE_CONVERSATION_UNAVAILABLE');
    expect(h.claim).toHaveBeenCalledOnce();
    expect(h.seen).toHaveLength(0);
    expect(h.frames.every(frame => [undefined, AGENT_STAGE, AGENT_DISCARD].includes(object(frame.body).operation as string)))
      .toBe(true);
    expect(native).toHaveBeenCalledWith('agent_hub_discard_command', { ticket: h.claim.mock.calls[0][1] });
  } finally { h.close(); }
});

it('releases the idle peer after two minutes and renegotiates the next command', async () => {
  vi.useFakeTimers();
  const ticket = crypto.randomUUID();
  const stop = vi.fn();
  const dial = vi.fn();
  const client = new ConversationToolClient((_identity, _device, events) => {
    dial();
    return {
      start: events.ready, stop,
      request: async <T,>(method: string, body?: unknown) => (method === 'connect'
        ? { conversationToolsV1: true, remoteCuaV1: true }
        : object(body).operation === AGENT_STAGE ? { ticket } : { ok: true, value: clicked }) as T,
    };
  }, async () => true);
  try {
    await client.request(call('list_windows'));
    await vi.advanceTimersByTimeAsync(119_999);
    expect(stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(stop).toHaveBeenCalledOnce();
    await client.request(call('list_windows'));
    expect(dial).toHaveBeenCalledTimes(2);
    await client.request(call('end_session'));
    expect(stop).toHaveBeenCalledTimes(2);
  } finally { client.close(); }
});

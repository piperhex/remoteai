// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { hostedFetch } from '../../../../shared/platform/localBackend';
import { openHostedChannel, type HostedChannel } from '../../../../shared/platform/hostedChannel';
import { hostedServer } from './hostedEvents.test.fixture';

vi.mock('../../../../shared/platform/localBackend', () => ({
  hostedFetch: vi.fn(), isHostedWebApp: true,
  HostedAccessRejected: class extends Error {},
  requestWithHostedWebApiKey: (run: (key: string) => Promise<unknown>) => run(''),
}));
const channels: HostedChannel<unknown>[] = [];
const reply = (result: unknown) => new Response(JSON.stringify({ ok: true, result }));
const opened = () => reply({ id: 'stream-a', token: 'owner-secret', result: { id: 'terminal-a' } });
type Operation = { action: string; cursor?: number; id?: string; token?: string; command?: string; args?: unknown;
  streams?: { id: string; token: string; cursor: number }[] };
const calls: Operation[] = [];
function server(handler: (body: Operation, init: RequestInit) => Promise<Response> | Response) {
  vi.mocked(hostedFetch).mockImplementation(async (path, init = {}) => {
    expect(path).toBe('/__codex_switch__/streams');
    const body = JSON.parse(String(init.body)) as Operation;
    calls.push(body);
    if (body.action === 'open') return opened();
    if (body.action === 'close') return reply(null);
    expect(body.action).toBe('invoke');
    return handler(body, init);
  });
  hostedServer(async (message, socket) => {
    try {
      const results = [];
      for (const reader of message.streams) {
        const operation = { ...reader, action: 'subscribe' };
        calls.push(operation);
        const response = await handler(operation, { signal: socket.abort.signal });
        if (!response.ok) { socket.disconnect(4001); return; }
        const value = await response.json();
        results.push({ id: reader.id, poll: value.result });
      }
      if (socket.sent.length === 1) socket.ready();
      socket.batch(results);
    } catch { socket.disconnect(); }
  });
}
function pending(init: RequestInit): Promise<Response> {
  return new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
}
afterEach(async () => {
  await Promise.all(channels.splice(0).map(channel => channel.close()));
  calls.length = 0;
  vi.useRealTimers(); vi.clearAllMocks(); vi.unstubAllGlobals();
});

it('binds every read and mutation to its owner and decodes named binary events', async () => {
  const onEvent = vi.fn(); const onBinary = vi.fn();
  server((body, init) => body.action === 'invoke' ? reply('written') : body.cursor === 0
    ? reply({ events: [{ sequence: 1, channel: 'onEvent', payload: { value: 1 } },
      { sequence: 2, channel: 'bulk', binary: 'AP9B' }], closed: false }) : pending(init));
  const channel = await openHostedChannel({ command: 'codex_gui_terminal_open', onEvent, onBinary });
  channels.push(channel);
  expect(await channel.request('codex_gui_terminal_command', { request: { type: 'write', id: 'terminal-a' } }))
    .toBe('written');
  await vi.waitFor(() => expect(onBinary).toHaveBeenCalledOnce());
  expect(onEvent).toHaveBeenCalledWith({ value: 1 }, 'onEvent');
  expect([...new Uint8Array(onBinary.mock.calls[0][0])]).toEqual([0, 255, 65]);
  expect(calls.filter(body => body.action !== 'open')).toEqual(expect.arrayContaining([
    expect.objectContaining({ action: 'subscribe', id: 'stream-a', token: 'owner-secret', cursor: 2 }),
    expect.objectContaining({ action: 'invoke', id: 'stream-a', token: 'owner-secret' }),
  ]));
});

it('retries only the failed read with the same cursor and reports reconnecting', async () => {
  vi.useFakeTimers();
  let polls = 0;
  const onEvent = vi.fn(); const onState = vi.fn();
  server((body, init) => {
    if (body.action === 'invoke') throw new TypeError('uncertain mutation result');
    if (++polls === 1) throw new TypeError('network disconnected');
    return polls === 2 ? reply({ events: [{ sequence: 1, channel: 'onEvent', payload: 'output' }], closed: false })
      : pending(init);
  });
  const channel = await openHostedChannel({ command: 'codex_gui_terminal_open', onEvent, onState });
  channels.push(channel);
  await expect(channel.request('write')).rejects.toThrow('uncertain mutation result');
  await vi.waitFor(() => expect(onState).toHaveBeenCalledWith('reconnecting'));
  await vi.advanceTimersByTimeAsync(500);
  expect(onState).toHaveBeenCalledWith('reconnecting');
  expect(onEvent).toHaveBeenCalledExactlyOnceWith('output', 'onEvent');
  expect(calls.filter(body => body.action === 'invoke')).toHaveLength(1);
  expect(calls.filter(body => body.action === 'subscribe').slice(0, 2).map(body => body.cursor)).toEqual([0, 0]);
});

it('terminates on lost sequence and does not silently discard terminal bytes', async () => {
  const onState = vi.fn(); const onEvent = vi.fn();
  server(() => reply({ events: [{ sequence: 2, channel: 'onEvent', payload: 'lost first event' }], closed: false }));
  const channel = await openHostedChannel({ command: 'codex_gui_terminal_open', onEvent, onState });
  channels.push(channel);
  await vi.waitFor(() => expect(onState).toHaveBeenCalledWith('closed', 'client.hostedStream.closed'));
  expect(onEvent).not.toHaveBeenCalled();
  await expect(channel.request('write')).rejects.toThrow('client.hostedStream.closed');
});

it('waits for an abandoned server poll to finish instead of closing the underlying session', async () => {
  vi.useFakeTimers();
  let polls = 0;
  const onEvent = vi.fn(); const onState = vi.fn();
  server((_body, init) => ++polls === 1 ? reply({ events: [], retry: true, closed: false })
    : polls === 2 ? reply({ events: [{ sequence: 1, channel: 'onEvent', payload: 'resumed' }], closed: false })
      : pending(init));
  const channel = await openHostedChannel({ command: 'codex_gui_terminal_open', onEvent, onState });
  channels.push(channel);
  // Native Response.json streams can finish after fake time has advanced under a loaded worker.
  await vi.waitFor(() => expect(onState).toHaveBeenCalledWith('reconnecting'));
  await vi.advanceTimersByTimeAsync(500);
  expect(onState).toHaveBeenCalledWith('reconnecting');
  expect(onState).not.toHaveBeenCalledWith('closed', expect.anything());
  await vi.waitFor(() => expect(onEvent).toHaveBeenCalledExactlyOnceWith('resumed', 'onEvent'));
});

it('keeps one subscription and closes it when the page leaves', async () => {
  let active = 0;
  server((_body, init) => { active++; return pending(init).finally(() => active--); });
  const channel = await openHostedChannel({ command: 'codex_gui_ssh_open', onEvent: vi.fn() });
  channels.push(channel);
  await vi.waitFor(() => expect(active).toBe(1));
  window.dispatchEvent(new Event('pagehide'));
  await vi.waitFor(() => expect(active).toBe(0));
  expect(calls.filter(body => body.action === 'subscribe')).toHaveLength(1);
  expect(calls.filter(body => body.action === 'close')).toHaveLength(1);
});

it('rejects server authentication failures without a reconnect loop', async () => {
  const onState = vi.fn();
  server(() => new Response('', { status: 401 }));
  const channel = await openHostedChannel({ command: 'codex_gui_terminal_open', onEvent: vi.fn(), onState });
  channels.push(channel);
  await vi.waitFor(() => expect(onState).toHaveBeenCalledWith('closed', 'client.hostedStream.closed'));
  expect(calls.filter(body => body.action === 'subscribe')).toHaveLength(1);
});

it('authorizes child paths with the parent capability and refuses children after parent close', async () => {
  let sequence = 0;
  vi.mocked(hostedFetch).mockImplementation(async (_path, init = {}) => {
    const body = JSON.parse(String(init.body)) as Operation;
    calls.push(body);
    if (body.action === 'open') return reply({ id: `stream-${++sequence}`, token: `secret-${sequence}`, result: null });
    if (body.action === 'close') return reply(null);
    return pending(init);
  });
  const parent = await openHostedChannel({ command: 'gui_remote_open', onEvent: vi.fn() });
  channels.push(parent);
  const child = await openHostedChannel({ parent, command: 'remote_native_path_open', onEvent: vi.fn(),
    args: { request: { sessionId: 'chat', bulk: false } } });
  channels.push(child);
  expect(calls.filter(call => call.action === 'open')[1]).toEqual({ action: 'open', command: 'remote_native_path_open',
    args: { request: { sessionId: 'chat', bulk: false }, parent: { id: 'stream-1', token: 'secret-1' } } });
  await parent.close();
  await expect(openHostedChannel({ parent, command: 'remote_native_path_open', onEvent: vi.fn() }))
    .rejects.toThrow('client.hostedStream.closed');
  expect(calls.filter(call => call.action === 'open')).toHaveLength(2);
});

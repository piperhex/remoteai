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
type Reader = { id: string; token: string; cursor: number };
type Request = { action: string; id?: string; streams?: Reader[] };
const channels: HostedChannel<unknown>[] = [];
const batches: Reader[][] = [];
let nextId = 0;
const reply = (result: unknown) => new Response(JSON.stringify({ ok: true, result }));
const frame = (reader: Reader) => ({ sequence: reader.cursor + 1, channel: 'event', payload: reader.id });
function pending(signal?: AbortSignal | null): Promise<Response> {
  return new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted'))));
}
function server(poll: (readers: Reader[], init: RequestInit) => Promise<Response> | Response) {
  vi.mocked(hostedFetch).mockImplementation(async (_path, init = {}) => {
    const request = JSON.parse(String(init.body)) as Request;
    if (request.action === 'open') return reply({ id: `stream-${++nextId}`, token: `owner-${nextId}`, result: null });
    if (request.action === 'close') return reply(null);
    if (request.action === 'invoke') return reply('sent');
    throw new Error('unexpected HTTP request');
  });
  hostedServer(async (request, socket) => {
    if (socket.sent.length === 1) socket.ready();
    const readers = request.streams;
    batches.push(readers);
    try {
      const response = await poll(readers, { signal: socket.abort.signal });
      socket.batch((await response.json()).result);
    } catch { socket.disconnect(); }
  });
}
async function open(count: number, onEvent = vi.fn(), onState = vi.fn()) {
  channels.push(...await Promise.all(Array.from({ length: count }, () =>
    openHostedChannel({ command: 'gui_remote_open', onEvent, onState }))));
}
afterEach(async () => {
  await Promise.all(channels.splice(0).map(channel => channel.close()));
  batches.length = 0; nextId = 0; vi.clearAllMocks(); vi.unstubAllGlobals();
});

it('eight idle channels share one subscription with independent ownership and acknowledgement cursors', async () => {
  let release!: () => void;
  let active = 0; let peak = 0;
  const onEvent = vi.fn();
  server((readers, init) => {
    peak = Math.max(peak, ++active);
    if (batches.length > 1) return pending(init.signal).finally(() => active--);
    return new Promise<Response>(resolve => { release = () => resolve(reply(readers.map(reader => ({
      id: reader.id, poll: { events: [frame(reader)], closed: false },
    })))); }).finally(() => active--);
  });
  await open(8, onEvent);
  await vi.waitFor(() => expect(batches).toHaveLength(1));
  expect(batches[0]).toHaveLength(8);
  expect(await channels[7].request('send')).toBe('sent');
  expect(active).toBe(1);
  release();
  await vi.waitFor(() => expect(onEvent).toHaveBeenCalledTimes(8));
  await vi.waitFor(() => expect(batches).toHaveLength(2));
  expect(peak).toBe(1);
  expect(batches[1].every(reader => reader.cursor === 1 && reader.token === `owner-${reader.id.slice(7)}`)).toBe(true);
});

it('joining and closing channels does not cancel another reader or deliver to a closed view', async () => {
  let release!: () => void;
  let signal: AbortSignal | null | undefined;
  const onEvent = vi.fn();
  server((readers, init) => {
    if (batches.length > 1) return pending(init.signal);
    signal = init.signal;
    return new Promise<Response>(resolve => { release = () => resolve(reply(readers.map(reader => ({
      id: reader.id, poll: { events: [frame(reader)], closed: false },
    })))); });
  });
  await open(2, onEvent);
  await vi.waitFor(() => expect(batches).toHaveLength(1));
  await open(1, onEvent);
  await channels[0].close();
  expect(signal?.aborted).toBe(false);
  release();
  await vi.waitFor(() => expect(onEvent).toHaveBeenCalledExactlyOnceWith('stream-2', 'event'));
  await vi.waitFor(() => expect(batches.at(-1)?.find(reader => reader.id === 'stream-2')?.cursor).toBe(1));
  expect(batches.at(-1)?.map(reader => reader.id).sort()).toEqual(['stream-2', 'stream-3']);
});

it('an expired member fails independently and does not stop healthy channels', async () => {
  const onEvent = vi.fn(); const onState = vi.fn();
  server((readers, init) => batches.length > 1 ? pending(init.signal) : reply(readers.map((reader, index) =>
    index === 0 ? { id: reader.id, error: 'client.hostedStream.closed' }
      : { id: reader.id, poll: { events: [frame(reader)], closed: false } })));
  await open(2, onEvent, onState);
  await vi.waitFor(() => expect(onState).toHaveBeenCalledWith('closed', 'client.hostedStream.closed'));
  expect(onEvent).toHaveBeenCalledExactlyOnceWith('stream-2', 'event');
  await expect(channels[0].request('send')).rejects.toThrow();
  expect(await channels[1].request('send')).toBe('sent');
});

it('rotates first-reader priority so a full output batch cannot starve any of three channels', async () => {
  const onEvent = vi.fn();
  server((readers, init) => batches.length > 3 ? pending(init.signal) : reply(readers.map((reader, index) => ({
    id: reader.id, poll: { events: index === 0 ? [frame(reader)] : [], closed: false },
  }))));
  await open(3, onEvent);
  await vi.waitFor(() => expect(onEvent).toHaveBeenCalledTimes(3));
  expect(new Set(onEvent.mock.calls.map(call => call[0])).size).toBe(3);
});

it('aborts the shared request only after its final consumer leaves', async () => {
  let signal: AbortSignal | null | undefined;
  server((_readers, init) => { signal = init.signal; return pending(signal); });
  await open(2);
  await vi.waitFor(() => expect(batches).toHaveLength(1));
  await channels[0].close(); expect(signal?.aborted).toBe(false);
  await channels[1].close(); expect(signal?.aborted).toBe(true);
});

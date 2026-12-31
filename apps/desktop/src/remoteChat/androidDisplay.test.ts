// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { invoke } from '../api/backend';
import { ChatOperations } from './operations';
import { createGuiToolsClient } from '../../../../shared/remote-chat/guiTools';
import { ChatRpc } from '../../../../shared/remote-chat/rpc';
import { ANDROID_DISPLAY, type DisplayRequest } from '../../../../shared/android-display/protocol';

vi.mock('../api/backend', async importOriginal => ({
  ...await importOriginal<typeof import('../api/backend')>(), invoke: vi.fn(),
}));
afterEach(() => vi.restoreAllMocks());

it('routes Android actions to the selected host, deduplicates lifecycle requests and evicts media', async () => {
  const host = new ChatOperations();
  const backend = vi.mocked(invoke);
  backend.mockImplementation(async (command, args) => {
    if (command !== 'android_display') throw new Error('Unexpected command');
    const { request } = args as { request: DisplayRequest };
    if (request.action === 'read') return { data: btoa('frame') };
    if (request.action === 'attach') return { binding: 'token' };
    if (request.action === 'state') return { sessions: [], devices: [] };
    throw new Error('client.androidDisplay.replaced');
  });
  let id = 'attach';
  const client = createGuiToolsClient(async <T>(body: object) => {
    const reply = await host.execute({ kind: 'request', id, method: 'request', body });
    if (reply.error) throw new Error(reply.error);
    return reply.data as T;
  }).android;
  const attach = { action: 'attach', id: 'a', audio: true } as const;
  await Promise.all([client.call(attach), client.call(attach)]);
  await client.call(attach);
  expect(backend.mock.calls).toEqual([['android_display', { request: attach, remoteOwner: 'default' }]]);
  await expect(client.call({ ...attach, id: 'b' })).rejects.toThrow('Request id reused');
  id = 'reader';
  const reader = { id: 'a', binding: 'token', sequence: 1 };
  expect(new TextDecoder().decode(await client.read(reader))).toBe('frame');
  await client.read(reader);
  expect(backend.mock.calls).toHaveLength(3);
  expect(backend.mock.calls[1]).toEqual(['android_display', {
    request: { action: 'read', reader }, remoteOwner: 'default',
  }]);
  id = 'state';
  await client.call({ action: 'state' });
  await client.call({ action: 'state' });
  expect(backend.mock.calls).toHaveLength(5);
  id = 'detach';
  const request = { action: 'detach', id: 'a', binding: 'old' };
  const result = await host.execute({ kind: 'request', id, method: 'request',
    body: { operation: ANDROID_DISPLAY, request } });
  expect(result.error).toBe('client.androidDisplay.replaced');
});

it('binds remote display controls to the authenticated link, ignoring any caller-provided owner', async () => {
  const host = new ChatOperations();
  const backend = vi.mocked(invoke);
  backend.mockReset().mockImplementation(async (_command, args) => {
    const { request, remoteOwner } = args as { request: DisplayRequest; remoteOwner?: string };
    if (request.action === 'attach') return { binding: 'token' };
    if (remoteOwner !== 'office-viewer') throw new Error('client.androidDisplay.replaced');
  });
  const send = (request: DisplayRequest, owner = 'office-viewer') => host.execute({
    kind: 'request', id: request.action, method: 'request',
    body: { operation: ANDROID_DISPLAY, remoteOwner: 'forged', request },
  }, request.action === 'attach' ? 'relay' : 'direct', owner);
  const attach = { action: 'attach', id: 'app', audio: false } as const;
  const input: DisplayRequest = { action: 'input', id: 'app', binding: 'token', sequence: 1,
    events: [{ kind: 'touch', action: 0, x: 100, y: 200, width: 720, height: 1280 }] };
  expect((await send(attach)).data).toEqual({ binding: 'token' });
  expect((await send(input)).error).toBeUndefined();
  expect((await send(input, 'second-viewer')).error).toBe('client.androidDisplay.replaced');
  expect(backend.mock.calls).toEqual([
    ['android_display', { request: attach, remoteOwner: 'office-viewer' }],
    ['android_display', { request: input, remoteOwner: 'office-viewer' }],
    ['android_display', { request: input, remoteOwner: 'second-viewer' }],
  ]);
});

it('evicts APK chunk acknowledgments but never replays ADB setup or package changes', async () => {
  const host = new ChatOperations();
  const backend = vi.mocked(invoke);
  backend.mockReset().mockResolvedValue(undefined);
  const send = (id: string, request: DisplayRequest) =>
    host.execute({ kind: 'request', id, method: 'request', body: { operation: ANDROID_DISPLAY, request } });
  const write = { action: 'writeInstall', upload: 'token', offset: 0, data: 'UEsDBA==' } as const;
  const finish = { action: 'finishInstall', upload: 'token' } as const;
  const setup = { action: 'installAdb' } as const;
  const uninstall = { action: 'uninstall', serial: 'usb', user: 0, package: 'org.example' } as const;
  for (const request of [write, finish, uninstall, setup]) {
    await send(request.action, request);
    await send(request.action, request);
  }
  expect(backend.mock.calls).toEqual([write, write, finish, uninstall, setup].map(request =>
    ['android_display', { request, remoteOwner: 'default' }]));
});

it('waits for Android confirmation without extending ordinary reads or resending package changes', async () => {
  vi.useFakeTimers();
  const send = vi.fn(async () => {});
  const rpc = new ChatRpc({ send, event: () => {}, prefix: 'phone' });
  const client = createGuiToolsClient(body => rpc.request('request', body)).android;
  try {
    const pending = Promise.allSettled([
      client.call({ action: 'finishInstall', upload: 'token' }),
      client.call({ action: 'uninstall', serial: 'usb', user: 0, package: 'org.example' }),
      client.call({ action: 'state' }),
    ]);
    vi.advanceTimersByTime(180_000);
    rpc.receive({ kind: 'response', id: 'phone:1' });
    rpc.receive({ kind: 'response', id: 'phone:2' });
    rpc.receive({ kind: 'response', id: 'phone:3' });
    expect((await pending).map(item => item.status)).toEqual(['fulfilled', 'fulfilled', 'rejected']);
    expect(send).toHaveBeenCalledTimes(3);
  } finally {
    rpc.close();
    vi.useRealTimers();
  }
});

it('replays only a missing media batch with the same RPC id, viewer and sequence', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  const send = vi.fn(async () => {});
  const rpc = new ChatRpc({ send, event: () => {}, prefix: 'screen' });
  const client = createGuiToolsClient(body => rpc.request('request', body)).android;
  const viewer = { id: 'app', binding: 'viewer' };
  const reader = { ...viewer, sequence: 8 };
  try {
    const batch = client.read(reader);
    const input = client.call({ action: 'input', ...viewer, sequence: 5,
      events: [{ kind: 'key', down: true, code: 67, meta: 0 }] });
    const reset = client.call({ action: 'reset', ...viewer });
    const completed = Promise.allSettled([batch, input, reset]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(send).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1500);
    expect(send).toHaveBeenCalledTimes(4);
    expect(send.mock.calls[3]).toEqual(send.mock.calls[0]);
    rpc.receive({ kind: 'response', id: 'screen:1', data: { data: btoa('eight') } });
    expect(new TextDecoder().decode(await batch)).toBe('eight');
    const next = client.read({ ...reader, sequence: 9 });
    rpc.receive({ kind: 'response', id: 'screen:1', data: { data: btoa('old') } });
    rpc.receive({ kind: 'response', id: 'screen:4', data: { data: btoa('nine') } });
    expect(new TextDecoder().decode(await next)).toBe('nine');
    await vi.advanceTimersByTimeAsync(6000);
    expect(send).toHaveBeenCalledTimes(5);
    for (const id of ['screen:2', 'screen:3']) rpc.receive({ kind: 'response', id });
    expect((await completed).every(result => result.status === 'fulfilled')).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    rpc.close();
    vi.useRealTimers();
  }
});

it('expires a lost read before the viewer lease and skips redundant retries on a path switch', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  const send = vi.fn(async () => {});
  const rpc = new ChatRpc({ send, event: () => {}, prefix: 'display' });
  const client = createGuiToolsClient(body => rpc.request('request', body)).android;
  const reader = { id: 'app', binding: 'viewer', sequence: 1 };
  try {
    const first = client.read(reader);
    await vi.advanceTimersByTimeAsync(500);
    rpc.retry();
    await vi.advanceTimersByTimeAsync(2500);
    expect(send).toHaveBeenCalledTimes(2);
    rpc.receive({ kind: 'response', id: 'display:1', data: { data: btoa('first') } });
    await first;
    const missing = expect(client.read({ ...reader, sequence: 2 }))
      .rejects.toThrow('client.androidDisplay.disconnected');
    await vi.advanceTimersByTimeAsync(7999);
    await missing;
    expect(send).toHaveBeenCalledTimes(4);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    rpc.close();
    vi.useRealTimers();
  }
});

it('cancels only the detached reader and does not repeat a write still in flight', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  let sent!: () => void;
  const send = vi.fn(async () => {});
  const rpc = new ChatRpc({ send, event: () => {}, prefix: 'lease' });
  const client = createGuiToolsClient(body => rpc.request('request', body)).android;
  const old = { id: 'app', binding: 'old' };
  try {
    const first = expect(client.read({ ...old, sequence: 1 })).rejects.toThrow('client.androidDisplay.replaced');
    send.mockImplementationOnce(() => new Promise<void>(resolve => { sent = resolve; }));
    const current = client.read({ id: 'app', binding: 'current', sequence: 1 });
    const detach = client.call({ action: 'detach', ...old });
    await first;
    rpc.receive({ kind: 'response', id: 'lease:3' });
    await detach;
    await vi.advanceTimersByTimeAsync(3000);
    expect(send).toHaveBeenCalledTimes(3);
    sent();
    rpc.receive({ kind: 'response', id: 'lease:2', data: { data: btoa('fresh') } });
    expect(new TextDecoder().decode(await current)).toBe('fresh');
    const last = expect(client.read({ id: 'app', binding: 'current', sequence: 2 })).rejects.toThrow();
    rpc.close();
    await last;
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    rpc.close();
    vi.useRealTimers();
  }
});

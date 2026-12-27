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
  expect(backend.mock.calls).toEqual([['android_display', { request: attach }]]);
  await expect(client.call({ ...attach, id: 'b' })).rejects.toThrow('Request id reused');
  id = 'reader';
  const reader = { id: 'a', binding: 'token', sequence: 1 };
  expect(new TextDecoder().decode(await client.read(reader))).toBe('frame');
  await client.read(reader);
  expect(backend.mock.calls).toHaveLength(3);
  expect(backend.mock.calls[1]).toEqual(['android_display', { request: { action: 'read', reader } }]);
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

it('evicts APK chunk acknowledgments but never replays a completed install or uninstall', async () => {
  const host = new ChatOperations();
  const backend = vi.mocked(invoke);
  backend.mockReset().mockResolvedValue(undefined);
  const send = (id: string, request: DisplayRequest) =>
    host.execute({ kind: 'request', id, method: 'request', body: { operation: ANDROID_DISPLAY, request } });
  const write = { action: 'writeInstall', upload: 'token', offset: 0, data: 'UEsDBA==' } as const;
  const finish = { action: 'finishInstall', upload: 'token' } as const;
  const uninstall = { action: 'uninstall', serial: 'usb', user: 0, package: 'org.example' } as const;
  for (const request of [write, finish, uninstall]) {
    await send(request.action, request);
    await send(request.action, request);
  }
  expect(backend.mock.calls).toEqual([write, write, finish, uninstall].map(request =>
    ['android_display', { request }]));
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

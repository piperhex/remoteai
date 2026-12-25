// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { invoke } from '../api/backend';
import { ChatOperations } from './operations';
import { createGuiToolsClient } from '../../../../shared/remote-chat/guiTools';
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

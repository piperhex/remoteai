// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { invoke } from '../api/backend';
import { ChatOperations } from './operations';
import { remotePortClient, type EndTarget } from '../../../../shared/port-manager/protocol';
import { portFixture } from '../../../../shared/testing/portFixture';

vi.mock('../api/backend', async importOriginal => ({
  ...await importOriginal<typeof import('../api/backend')>(), invoke: vi.fn(),
}));
afterEach(() => vi.restoreAllMocks());

it('forwards the selected owner unchanged, deduplicates retries and does not reuse port snapshots', async () => {
  const host = new ChatOperations();
  const ports = portFixture();
  const backend = vi.mocked(invoke);
  backend.mockImplementation(async (command, args) => {
    if (command === 'list_port_owners') return ports({ operation: 'guiPortList' });
    if (command === 'end_port_process') return ports({ ...args, operation: 'guiPortProcessEnd' });
    throw new Error('Unexpected command');
  });
  let id = 'read';
  const client = remotePortClient(async <T>(body: object) => {
    const reply = await host.execute({ kind: 'request', id, method: 'request', body });
    if (reply.error) throw new Error(reply.error);
    return reply.data as T;
  });
  const { port, pid, token } = (await client.list()).find(row => row.port === 3000 && row.pid === 9452)!;
  const target: EndTarget = { port, pid, token: token! };
  id = 'end';
  await Promise.all([client.end(target), client.end(target)]);
  expect(backend.mock.calls.filter(([command]) => command === 'end_port_process')).toEqual([
    ['end_port_process', { target }],
  ]);
  id = 'read';
  const fresh = await client.list();
  expect(fresh.some(owner => owner.pid === pid)).toBe(false);
  expect(fresh.some(owner => owner.port === port)).toBe(true);
  id = 'stale';
  await expect(client.end(target)).rejects.toThrow('client.portManager.changed');
});

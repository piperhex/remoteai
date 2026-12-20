import { expect, it, vi } from 'vitest';
import type { PaseoAgent, PaseoAgentUpdate, PaseoClient } from '@getpaseo/client';
import { CliDirectory } from './directory';
import { CliListDirectory } from '../../../shared/cli-gui/directory';
import { coalesceCliChanges } from '../../../shared/cli-gui/changes';
import type { CliChange, CliRequest, CliSession, CliTransport } from '../../../shared/cli-gui/types';

const session = (id: string, engine: 'claude' | 'gemini' = 'claude'): CliSession => ({
  id, engine, title: `Test ${id}`, cwd: '/fixture', status: 'idle', updatedAt: '2026-11-17T00:00:00Z',
  archived: false, permissions: [], model: 'test',
});

function fixture() {
  const rows = Array.from({ length: 1200 }, (_, index) => session(String(index).padStart(4, '0'),
    index % 2 ? 'gemini' : 'claude'));
  let receive: (event: PaseoAgentUpdate) => void = () => {};
  const changed = vi.fn<(event: CliChange) => void>();
  const host = new CliDirectory({ session: async agent => rows.find(row => row.id === agent.id)!, changed });
  const client = { agents: {
    subscribe: (listener: typeof receive) => { receive = listener; return () => {}; },
    list: vi.fn(async ({ page: { cursor, limit } }: { page: { cursor?: string; limit: number } }) => {
      const offset = Number(cursor ?? 0);
      return { entries: rows.slice(offset, offset + limit).map(row => ({ agent: { id: row.id, provider: row.engine,
        archivedAt: row.archived ? row.updatedAt : null,
        labels: { remoteai: 'cli-gui', remoteaiPhoneId: row.phoneId } } as unknown as PaseoAgent })),
      pageInfo: { nextCursor: offset + limit < rows.length ? String(offset + limit) : null } };
    }),
  } } as unknown as PaseoClient;
  return { rows, host, client, changed, receive: (value: PaseoAgentUpdate) => receive(value) };
}

it('isolates phone sessions in CLI projects, search, live updates and checkpoints', async () => {
  const { rows, host, client, changed } = fixture();
  rows[2].phoneId = 'a';
  rows[4].phoneId = 'b';
  const query = { engine: 'claude', action: 'syncList', archived: false, projects: true } as const;
  const phone = { deviceId: 'a', name: 'Test phone' };
  const first = await host.request(client, { ...query, phone });
  const normal = await host.request(client, query);
  const search = await host.request(client, { ...query, projects: false, phone, search: 'Test' });
  for (const result of [first, normal, search]) {
    if (result.kind !== 'snapshot') throw new Error('snapshot expected');
    const ids = result.entries.flatMap(row => row.kind === 'session' ? [row.value.id] : []);
    if (result === normal) expect(ids).not.toContain('0002');
    else expect(ids).toEqual(['0002']);
    expect(ids).not.toContain('0004');
  }
  if (first.kind !== 'snapshot') throw new Error('snapshot expected');
  const response = await host.request(client, { ...query, checkpoint: first.checkpoint });
  expect(response.kind).toBe('resetRequired');
  changed.mockClear();
  host.observe({ ...rows[4], title: 'other phone only' });
  expect(changed).not.toHaveBeenCalled();
});

it('returns bounded engine pages and replays only the changed engine with empty unchanged resume', async () => {
  const test = fixture();
  const snapshot = await test.host.request(test.client, { engine: 'claude', action: 'syncList', archived: false });
  if (snapshot.kind !== 'snapshot') throw new Error('snapshot expected');
  expect(snapshot.entries.filter(entry => entry.kind === 'session')).toHaveLength(50);
  expect(snapshot.entries.filter(entry => entry.kind === 'session').every(entry => entry.value.engine === 'claude')).toBe(true);
  const calls = vi.mocked(test.client.agents.list).mock.calls.length;
  expect(await test.host.request(test.client, { engine: 'claude', action: 'syncList', archived: false,
    checkpoint: snapshot.checkpoint })).toMatchObject({ kind: 'changes', upserts: [], removals: [] });
  expect(vi.mocked(test.client.agents.list).mock.calls).toHaveLength(calls);
  test.host.observe({ ...test.rows[0], title: 'Renamed' });
  const delta = await test.host.request(test.client, { engine: 'claude', action: 'syncList', archived: false,
    checkpoint: snapshot.checkpoint });
  expect(delta).toMatchObject({ kind: 'changes', upserts: [{ key: 'claude:0000', value: { title: 'Renamed' } }] });
  expect(test.changed.mock.lastCall![0].engine).toBe('claude');
  const next = await test.host.request(test.client, { engine: 'claude', action: 'syncList', archived: false,
    checkpoint: snapshot.checkpoint, more: true });
  expect(next.kind === 'changes' && next.upserts.filter(entry => entry.kind === 'session')).toHaveLength(51);
  test.host.close();
});

it('carries externally observed removal and archive transitions in the directory log', async () => {
  const test = fixture();
  const snapshot = await test.host.request(test.client, { engine: 'claude', action: 'syncList', archived: false });
  if (snapshot.kind !== 'snapshot') throw new Error('snapshot expected');
  test.host.observe({ ...test.rows[0], archived: true });
  test.receive({ kind: 'remove', agentId: test.rows[2].id });
  const delta = await test.host.request(test.client, { engine: 'claude', action: 'syncList', archived: false,
    checkpoint: snapshot.checkpoint });
  expect(delta).toMatchObject({ kind: 'changes', removals: [
    { key: 'claude:0000', reason: 'outOfScope' }, { key: 'claude:0002', reason: 'deleted' },
  ] });
  test.host.close();
});

it('clients deduplicate coalesced events and page responses while retaining older rows', async () => {
  const test = fixture();
  const apply = vi.fn();
  const transport: CliTransport = { subscribe: () => () => {}, request: async <T,>(request: CliRequest) => {
    if (request.action !== 'syncList') throw new Error('unexpected operation');
    return await test.host.request(test.client, request) as T;
  } };
  const client = new CliListDirectory({ transport, apply, failed: error => { throw error; } });
  const query = { engine: 'claude' as const, archived: false, search: '' };
  await client.read(query);
  test.changed.mockClear();
  test.host.observe({ ...test.rows[0], title: 'first' });
  test.host.observe({ ...test.rows[0], title: 'final' });
  const events = coalesceCliChanges(test.changed.mock.calls.map(([change]) => change));
  expect(events).toHaveLength(1);
  client.receive(events[0]);
  const count = apply.mock.calls.length;
  client.receive(events[0]);
  expect(apply.mock.calls).toHaveLength(count);
  await client.read(query, true);
  expect(apply.mock.lastCall![1]).toHaveLength(100);
  expect(apply.mock.lastCall![1].find((row: CliSession) => row.id === '0000')?.title).toBe('final');
  test.host.close();
});

it('shares the owned-agent scan, exposes cold projects and only loads the requested engine and project', async () => {
  const test = fixture();
  for (const [index, item] of test.rows.entries()) {
    item.cwd = index < 1000 ? '/active' : '/past-' + Math.floor((index - 1000) / 20);
    item.updatedAt = new Date(Date.UTC(2026, 0, 1) - index * 1000).toISOString();
  }
  test.rows[1199].backing = true;
  const base = { archived: false, projects: true, search: '', action: 'syncList' as const };
  const [claude, gemini] = await Promise.all((['claude', 'gemini'] as const).map(engine =>
    test.host.request(test.client, { ...base, engine, compact: engine === 'gemini' })));
  if (claude.kind !== 'snapshot' || gemini.kind !== 'snapshot') throw new Error('Expected initial snapshots');
  expect(test.client.agents.list).toHaveBeenCalledTimes(12);
  expect(claude.entries.filter(entry => entry.kind === 'project')).toHaveLength(11);
  expect(claude.entries.filter(entry => entry.kind === 'session')).toHaveLength(25);
  expect(gemini.entries.filter(entry => entry.kind === 'session')).toHaveLength(15);
  expect(gemini.entries.find(entry => entry.key === 'project:/past-9')).toMatchObject({ loaded: 0, count: 9 });
  const next = await test.host.request(test.client, { ...base, engine: 'claude', more: true,
    projectPage: { keys: ['project:/past-9'], limit: 5 }, checkpoint: claude.checkpoint });
  if (next.kind !== 'changes') throw new Error('Expected a page delta');
  const sessions = next.upserts.flatMap(entry => entry.kind === 'session' ? [entry.value] : []);
  expect(sessions).toHaveLength(5);
  expect(sessions.every(item => item.engine === 'claude' && item.cwd === '/past-9')).toBe(true);
  expect(test.client.agents.list).toHaveBeenCalledTimes(12);
  const unchanged = await test.host.request(test.client, { ...base, engine: 'claude', checkpoint: next.checkpoint });
  expect(unchanged).toMatchObject({ kind: 'changes', upserts: [], removals: [] });
  const changed = { ...test.rows[0], cwd: '/new', status: 'running' };
  test.host.observe(changed);
  const update = test.changed.mock.lastCall![0].batch!;
  expect(update.upserts.find(item => item.key === 'project:/new')).toMatchObject({ count: 1, running: 1 });
  test.receive({ kind: 'remove', agentId: changed.id });
  await vi.waitFor(() => expect(test.changed.mock.lastCall![0].batch?.removals)
    .toContainEqual({ key: 'project:/new', reason: 'outOfScope' }));
  test.host.close();
});

it('uses separate checkpoint scopes for legacy lists and project indexes', async () => {
  const test = fixture();
  const base = { archived: false, engine: 'gemini' as const, search: '', action: 'syncList' as const };
  const legacy = await test.host.request(test.client, base);
  if (legacy.kind !== 'snapshot') throw new Error('Expected legacy snapshot');
  expect(await test.host.request(test.client, { ...base, projects: true,
    checkpoint: legacy.checkpoint })).toEqual({ kind: 'resetRequired' });
  await expect(test.host.request(test.client, { ...base, projects: true, search: 'invalid' })).rejects.toThrow();
  test.host.close();
});

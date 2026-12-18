// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { initialState } from '../pages/codexGui/preferences';
import { guiSidebar } from '../pages/codexGui/sidebarBridge';
import { ChatDirectory } from './directory';
import { RemoteDirectory } from '../../../../shared/remote-chat/client/directory';
import { DIRECTORY_BYTE_BUDGET, projectKey } from '../../../../shared/chat/directory/projects';
import { projectDirectory, type ChatDirectoryEntry } from '../../../../shared/chat/directory/documents';
import type { DirectoryReply } from '../../../../shared/chat/directory/protocol';
import type { GuiState, Thread } from '../../../../shared/conversation/types';

let state: GuiState;
let rows: Thread[];
let host: ChatDirectory;
let detach: () => void;
let publish: () => void;
const query = { archived: false, search: '', projects: true };
const api = vi.hoisted(() => vi.fn());
vi.mock('../../../../shared/conversation/api', () => ({ guiApi: { request: api } }));
vi.mock('../pages/codexGui/session', () => ({ getGuiController: () => ({
  getSnapshot: () => state,
  readThreadList: async ({ cursor }: { cursor?: string }, { pageSize }: { pageSize: number }) => {
    const start = Number(cursor ?? 0);
    return { data: rows.slice(start, start + pageSize),
      nextCursor: start + pageSize < rows.length ? String(start + pageSize) : null };
  },
}) }));

function catalog(size = 1500, perProject = 5) {
  return Array.from({ length: size }, (_, index): Thread => ({
    id: randomUUID(), name: '测试会话 ' + String(index).padStart(4, '0'), preview: '',
    cwd: 'F:/projects/demo-' + String(index < 1000 ? 0 : Math.floor((index - 1000) / perProject) + 1).padStart(3, '0'),
    updatedAt: 1790000000 - index,
  }));
}
function read(body: object) {
  return host.request({ query, ...body }) as Promise<DirectoryReply<ChatDirectoryEntry>>;
}
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
beforeEach(() => {
  localStorage.clear();
  state = initialState();
  rows = catalog();
  api.mockReset().mockImplementation(async request => {
    if (request.operation === 'projectThreadIndex') {
      return rows.map(({ id, cwd, updatedAt }) => ({ id, cwd, updatedAt }));
    }
    if (request.operation !== 'groupThreadSummaries') throw new Error(request.operation);
    return rows.filter(row => request.threadIds.includes(row.id));
  });
  detach = guiSidebar.attach({ getSnapshot: () => state, subscribe: fn => { publish = fn; return () => true; },
    readState: {} as never });
  host = new ChatDirectory();
});
afterEach(() => detach());

it.each([false, true])('shows all 101 projects in the first response with compact=%s', async compact => {
  const first = await read({ action: 'sync', compact });
  if (first.kind !== 'snapshot') throw new Error('Expected a snapshot');
  const result = projectDirectory(first.entries, () => undefined);
  expect(result.sidebar.projects).toHaveLength(101);
  expect(result.threads).toHaveLength(compact ? 15 : 25);
  expect(result.cursor).toBeNull();
  const firstProject = result.sidebar.projects?.find(e => e.key === projectKey(rows[0].cwd));
  expect(firstProject).toMatchObject({ count: 1000, loaded: 5 });
  const tail = await read({ action: 'sync', checkpoint: first.checkpoint });
  expect(tail).toMatchObject({ kind: 'changes', upserts: [], removals: [] });
  expect(bytes(first)).toBeLessThanOrEqual(DIRECTORY_BYTE_BUDGET);
  expect(api).toHaveBeenCalledTimes(2);
  const last = rows.at(-1)!;
  const page = await read({ action: 'page', checkpoint: first.checkpoint,
    projectPage: { keys: [projectKey(last.cwd)], limit: 5 } });
  if (page.kind !== 'changes') throw new Error('Expected project delta');
  const additional = page.upserts.flatMap(entry => entry.kind === 'thread' ? [entry.value] : []);
  expect(additional.map(t => t.id)).toEqual(rows.slice(-5).map(t => t.id));
  expect(api.mock.lastCall![0].threadIds).toEqual(additional.map(t => t.id));
  expect(page.upserts.filter(e => e.kind === 'project')).toHaveLength(1);
  console.log('PROJECT_TRAFFIC', {
    compact, bytes: bytes(first) + bytes(tail), resume: bytes(tail), page: bytes(page),
  });
});

it('drains headers automatically, keeps one checkpoint and paints cached rows before reconnect', async () => {
  rows = catalog(1500, 1);
  const saved = new Map<string, string>();
  const store = { read: async (key: string) => saved.get(key) ?? null,
    write: async (key: string, data: string) => { saved.set(key, data); } };
  const sizes: number[] = [];
  const apply = vi.fn();
  const create = () => {
    const client = new RemoteDirectory({ apply, failed: vi.fn(), request: async <T,>(body: object) => {
      const response = await read(body);
      sizes.push(bytes(response));
      return response as T;
    } });
    client.storage = store;
    return client;
  };
  const client = create();
  const first = await client.read(query);
  expect(first.cursor).toBeTruthy();
  await vi.waitFor(() => expect(apply.mock.lastCall![1].sidebar.projects).toHaveLength(501));
  expect(apply.mock.lastCall![1].threads).toHaveLength(9);
  expect(Math.max(...sizes)).toBeLessThanOrEqual(DIRECTORY_BYTE_BUDGET);
  expect(api).toHaveBeenCalledTimes(2);
  await client.flush();
  client.disconnect();
  const next = create();
  const calls = sizes.length;
  apply.mockClear();
  await next.cached(false);
  expect(apply.mock.lastCall![1].sidebar.projects).toHaveLength(501);
  expect(sizes).toHaveLength(calls);
  await next.read(query);
  expect(sizes).toHaveLength(calls + 1);
  expect(sizes.at(-1)).toBeLessThan(500);
  console.log('PROJECT_INDEX_BATCHES', sizes);
});

it('keeps group placements, saved projects, moves and read status separate from chat paging', async () => {
  state.projects = ['/empty'];
  state.pinnedProjects = [rows.at(-1)!.cwd];
  state.grouping = { groups: [{ id: 'g', name: 'G', parentId: null }], projects: {},
    threads: { [rows[0].id]: 'g', [rows[1].id]: null } };
  state.projectOverrides = { [rows[2].id]: '/moved' };
  state.threadReadState = { [rows[2].id]: { turnId: 'a', unread: true } };
  publish();
  const first = await read({ action: 'sync' });
  if (first.kind !== 'snapshot') throw new Error('Expected snapshot');
  const keys = new Map(first.entries.map(entry => [entry.key, entry]));
  expect(keys.get('group:g')).toMatchObject({ kind: 'group', value: { id: 'g' } });
  expect(keys.get('members:g')).toMatchObject({ count: 1 });
  expect(keys.get('ungrouped')).toMatchObject({ count: 1 });
  expect(keys.get('project:/empty')).toMatchObject({ count: 0 });
  expect(keys.get('project:/moved')).toMatchObject({ count: 1, unread: 1 });
  expect(keys.get(projectKey(rows.at(-1)!.cwd))).toMatchObject({ loaded: 5 });
  state = { ...state, projectOverrides: { [rows[2].id]: '/next' } };
  publish();
  const delta = await read({ action: 'sync', checkpoint: first.checkpoint });
  expect(delta).toMatchObject({ removals: expect.arrayContaining([{ key: 'project:/moved', reason: 'outOfScope' }]),
    upserts: expect.arrayContaining([expect.objectContaining({ key: 'project:/next', count: 1 })]) });
});

it('continues after deletion, does not send duplicate rows and rejects unbounded project requests', async () => {
  const first = await read({ action: 'sync' });
  if (first.kind !== 'snapshot') throw new Error('Expected snapshot');
  guiSidebar.receive({ method: 'thread/deleted', params: { threadId: rows[4].id } });
  const keys = [projectKey(rows[0].cwd)];
  const body = { action: 'page', checkpoint: first.checkpoint };
  await expect(read({ ...body, projectPage: { keys, limit: 99 } })).rejects.toThrow();
  const next = await read({ ...body, projectPage: { keys, limit: 20 } });
  if (next.kind !== 'changes') throw new Error('Expected delta');
  expect(next.upserts.flatMap(e => e.kind === 'thread' ? [e.value.id] : [])).toEqual(rows.slice(5, 25).map(t => t.id));
  expect(next.removals).toContainEqual({ key: 'thread:' + rows[4].id, reason: 'deleted' });
  expect(next.upserts.find(e => e.key === keys[0])).toMatchObject({ count: 999, loaded: 24 });
});

async function relayBytes(replies: DirectoryReply<ChatDirectoryEntry>[]) {
  const { hotLinkHarness } = await import('./hotLinkHarness');
  const { testPacketCompression } = await import('./compressionTestCodec');
  const { encodeRelay } = await import('../../../../shared/remote-chat/relayWire');
  const { isCompressedPacket } = await import('../../../../shared/remote-chat/compressedPackets');
  vi.useFakeTimers();
  vi.setSystemTime(100_000);
  const pair = hotLinkHarness({ compression: { pc: testPacketCompression, phone: testPacketCompression } });
  try {
    pair.paths.direct = false;
    await vi.advanceTimersByTimeAsync(4500);
    const messages = replies.map((data, i) => ({ kind: 'response' as const, id: 'dir-' + i, data }));
    for (const message of messages) {
      const sent = pair.links.pc.send(message);
      await vi.advanceTimersByTimeAsync(500);
      await sent;
    }
    expect(pair.messages.phone).toEqual(messages);
    expect(pair.error).not.toHaveBeenCalled();
    const packets = pair.packets.filter(p => p.side === 'pc' && p.frame.kind === 'data');
    expect(packets.some(p => isCompressedPacket(p.payload))).toBe(true);
    return packets.reduce((total, { payload, path }) => {
      expect(path).toBe('relay');
      const wire = encodeRelay(JSON.stringify({ type: 'relay', sessionId: 'session', payload }));
      return total + wire.length;
    }, 0);
  } finally {
    pair.close();
    vi.useRealTimers();
  }
}

it('compares the actual legacy and negotiated directory payloads on the same host', async () => {
  const oldQuery = { archived: false, search: '' };
  const old = await read({ query: oldQuery, action: 'sync' });
  if (old.kind !== 'snapshot') throw new Error('Expected a legacy snapshot');
  expect(old.entries.filter(entry => entry.kind === 'thread')).toHaveLength(50);
  expect(old.entries.some(entry => entry.kind === 'project')).toBe(false);
  const fresh = await read({ action: 'sync' });
  if (fresh.kind !== 'snapshot') throw new Error('Expected a project snapshot');
  expect(await read({ action: 'sync', checkpoint: old.checkpoint })).toEqual({ kind: 'resetRequired' });
  let checkpoint = old.checkpoint;
  const tail = await read({ query: oldQuery, action: 'sync', checkpoint });
  const replies = [old, tail];
  const firstBytes = bytes(old) + bytes(tail);
  let total = firstBytes;
  const projects = new Set([rows[0].cwd]);
  let pages = 1;
  while (projects.size < 101 && pages < 31) {
    const page = await read({ query: oldQuery, action: 'page', checkpoint });
    if (page.kind !== 'changes') throw new Error('Expected legacy page');
    checkpoint = page.checkpoint;
    replies.push(page);
    total += bytes(page);
    pages++;
    for (const item of page.upserts) if (item.kind === 'thread') projects.add(item.value.cwd);
    if (pages === 20) expect(projects.size).toBe(1);
  }
  expect(projects.size).toBe(101);
  expect(pages).toBe(30);
  expect(bytes(fresh)).toBeLessThan(total / 25);
  console.log('LEGACY_TRAFFIC', { firstBytes, total, pages });
  const mobile = await read({ action: 'sync', compact: true });
  if (mobile.kind !== 'snapshot') throw new Error('Expected mobile snapshot');
  const legacy = await relayBytes(replies);
  const desktop = await relayBytes([fresh, await read({ action: 'sync', checkpoint: fresh.checkpoint })]);
  const phone = await relayBytes([mobile, await read({ action: 'sync', checkpoint: mobile.checkpoint })]);
  expect(desktop).toBeLessThan(legacy / 10);
  expect(phone).toBeLessThan(desktop);
  console.log('PROJECT_BINARY_RELAY', { legacy, desktop, phone });
});

it('replays a lost or concurrent page without advancing the project twice', async () => {
  const first = await read({ action: 'sync' });
  if (first.kind !== 'snapshot') throw new Error('Expected snapshot');
  const page = { action: 'page', checkpoint: first.checkpoint,
    projectPage: { keys: [projectKey(rows[0].cwd)], limit: 30 } };
  const [a, b] = await Promise.all([read(page), read(page)]);
  if (a.kind !== 'changes') throw new Error('Expected page');
  expect(b).toEqual(a);
  expect(await read(page)).toEqual(a);
  expect(a.upserts.filter(entry => entry.kind === 'thread')).toHaveLength(30);
  expect(api).toHaveBeenCalledTimes(3);
  const next = await read({ ...page, checkpoint: a.checkpoint });
  expect(next).toMatchObject({ upserts: expect.arrayContaining([
    expect.objectContaining({ key: projectKey(rows[0].cwd), loaded: 65 }),
  ]) });
});

it('keeps a deletion during an outstanding read after a global preference change', async () => {
  state = { ...state, threads: [rows[0]] };
  publish();
  const first = await read({ action: 'sync' });
  if (first.kind !== 'snapshot') throw new Error('Expected snapshot');
  const key = projectKey(rows[0].cwd);
  api.mockImplementationOnce(async request => {
    guiSidebar.receive({ method: 'thread/deleted', params: { threadId: rows[5].id } });
    guiSidebar.receive({ method: 'thread/deleted', params: { threadId: rows[0].id } });
    state = { ...state, pinnedProjects: [rows[0].cwd] };
    publish();
    return rows.filter(row => request.threadIds.includes(row.id));
  });
  const delta = await read({ action: 'page', checkpoint: first.checkpoint, projectPage: { keys: [key], limit: 20 } });
  if (delta.kind !== 'changes') throw new Error('Expected delta');
  expect(delta.upserts.find(entry => entry.key === key)).toMatchObject({ count: 998, loaded: 23 });
  expect(delta.upserts.some(entry => entry.key === 'thread:' + rows[5].id)).toBe(false);
  expect(delta.removals).toContainEqual({ key: 'thread:' + rows[0].id, reason: 'deleted' });
});

it('budgets long titles, paths, group assignments and pin metadata across automatic batches', async () => {
  rows = catalog(1300, 1).map(row => ({ ...row, cwd: '/项目/' + '工程/'.repeat(22) + row.cwd,
    name: '多语言测试'.repeat(100), preview: '预览'.repeat(120) }));
  const paths = [...new Set(rows.map(row => row.cwd))];
  state = { ...state, pinnedProjects: paths.slice(0, 150), grouping: {
    groups: [{ id: 'team', name: '工作', parentId: null }],
    projects: Object.fromEntries(paths.map(path => [path, 'team'])), threads: {},
  } };
  publish();
  let page = await read({ action: 'sync' });
  const entries = new Set<string>();
  let batches = 0;
  for (;;) {
    if (page.kind === 'resetRequired') throw new Error('Unexpected reset');
    expect(bytes(page)).toBeLessThanOrEqual(DIRECTORY_BYTE_BUDGET);
    const additions = page.kind === 'snapshot' ? page.entries : page.upserts;
    for (const entry of additions) entries.add(entry.key);
    const marker = additions.find(entry => entry.kind === 'page');
    expect(marker).toBeDefined();
    if (!marker?.cursor) break;
    expect(++batches).toBeLessThan(20);
    page = await read({ action: 'page', checkpoint: page.checkpoint });
  }
  expect(batches).toBeGreaterThan(1);
  for (const path of paths) {
    expect(entries.has(projectKey(path))).toBe(true);
    expect(entries.has('groupProject:' + path)).toBe(true);
  }
  expect(entries.has('projectPin:' + paths[149])).toBe(true);
});

it('keeps fallback list cursors manual when the host index is locked and retries it on refresh', async () => {
  api.mockRejectedValueOnce(new Error('database busy'));
  const calls: object[] = [];
  const client = new RemoteDirectory({ apply: vi.fn(), failed: vi.fn(), request: async <T,>(body: object) => {
    calls.push(body);
    return await read(body) as T;
  } });
  const fallback = await client.read(query);
  expect(fallback).toMatchObject({ listFallback: true, cursor: '50' });
  expect(fallback.threads).toHaveLength(50);
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(calls).toHaveLength(2);
  const more = await client.read(query, true);
  expect(more.threads).toHaveLength(100);
  const restored = await client.read(query, false, true);
  expect(restored.sidebar.projects).toHaveLength(101);
  expect(restored.cursor).toBeNull();
});

it('sends only the changed row and updates unread and running counts without paging history', async () => {
  const first = await read({ action: 'sync' });
  if (first.kind !== 'snapshot') throw new Error('Expected snapshot');
  const { id, cwd } = rows[0];
  guiSidebar.receive({ method: 'thread/name/updated', params: { threadId: id, threadName: 'renamed' } });
  const renamed = await read({ action: 'sync', checkpoint: first.checkpoint });
  if (renamed.kind !== 'changes') throw new Error('Expected rename');
  expect(renamed.upserts.map(entry => entry.key).sort()).toEqual(
    ['@metadata', 'presentation:' + id, 'thread:' + id]);
  expect(bytes(renamed)).toBeLessThan(1024);
  state = { ...state, threadReadState: { [id]: { turnId: 't1', unread: true } } };
  publish();
  const unread = await read({ action: 'sync', checkpoint: renamed.checkpoint });
  if (unread.kind !== 'changes') throw new Error('Expected receipt');
  expect(unread.upserts.some(entry => entry.kind === 'thread')).toBe(false);
  expect(unread.upserts.find(entry => entry.key === projectKey(cwd))).toMatchObject({ unread: 1 });
  guiSidebar.receive({ method: 'turn/started', params: { threadId: id,
    turn: { id: 't2', status: 'inProgress', items: [] } } });
  const running = await read({ action: 'sync', checkpoint: unread.checkpoint });
  expect(running).toMatchObject({ upserts: expect.arrayContaining([
    expect.objectContaining({ key: projectKey(cwd), running: 1, unread: 1 }),
  ]) });
  expect(api).toHaveBeenCalledTimes(2);
});

it('restores the requested project after the host has restarted while scrolling', async () => {
  const client = new RemoteDirectory({ apply: vi.fn(), failed: vi.fn(),
    request: async <T,>(body: object) => await read(body) as T });
  await client.read(query);
  host = new ChatDirectory();
  const last = rows.at(-1)!;
  const next = await client.read(query, true, false, { keys: [projectKey(last.cwd)], limit: 5 });
  expect(next.threads.some(row => row.id === last.id)).toBe(true);
});

it('removes a cold section whose summaries vanished between the index and preview', async () => {
  const first = await read({ action: 'sync' });
  if (first.kind !== 'snapshot') throw new Error('Expected snapshot');
  const key = projectKey(rows.at(-1)!.cwd);
  api.mockResolvedValueOnce([]);
  const page = await read({ action: 'page', checkpoint: first.checkpoint, projectPage: { keys: [key], limit: 5 } });
  expect(page).toMatchObject({ removals: [{ key, reason: 'outOfScope' }] });
});

it('bounds a bulk preference change and reconnects with an automatically continued snapshot', async () => {
  const first = await read({ action: 'sync' });
  if (first.kind !== 'snapshot') throw new Error('Expected snapshot');
  const listener = vi.fn();
  const stop = host.subscribe(listener);
  state = { ...state, pins: rows.map(row => row.id) };
  publish();
  stop();
  expect(listener).toHaveBeenCalledWith(expect.objectContaining({
    params: expect.objectContaining({ kind: 'resetRequired' }),
  }));
  expect(await read({ action: 'sync', checkpoint: first.checkpoint })).toEqual({ kind: 'resetRequired' });
  const next = await read({ action: 'sync' });
  if (next.kind !== 'snapshot') throw new Error('Expected snapshot');
  expect(bytes(next)).toBeLessThanOrEqual(DIRECTORY_BYTE_BUDGET);
  expect(next.entries.find(entry => entry.kind === 'page')).toMatchObject({ complete: false });
});

import { beforeEach, expect, it, vi } from 'vitest';
import type { DownloadTask } from '../../../../shared/downloads/types';
import { WebDownloadManager } from '../../../../shared/downloads/manager';
import { reconcileDownloads } from '../../../../shared/downloads/synchronization';
import { registerManagedDownloads } from '../../../../shared/downloads/managedTasks';
vi.mock('antd-mobile', () => ({ Dialog: { confirm: vi.fn() } }));

const mocks = vi.hoisted(() => ({ records: new Map<string, DownloadTask>(), active: [] as string[],
  pauseIds: [] as string[], onStore: vi.fn(), claim: vi.fn(), release: vi.fn(), pause: vi.fn(), refresh: vi.fn(), transfer: vi.fn() }));
vi.mock('../../../../shared/downloads/storage', () => ({
  listDownloads: async () => [...mocks.records.values()],
  storeDownload: async (task: DownloadTask) => { await mocks.onStore(task); mocks.records.set(task.id, structuredClone(task)); },
  deleteDownload: async (id: string) => { mocks.records.delete(id); },
}));
vi.mock('../../../../shared/downloads/backend', () => ({ downloadBackend: () => ({
  refresh: mocks.refresh, claim: mocks.claim, release: mocks.release, pause: mocks.pause,
}) }));
vi.mock('../../../../shared/downloads/transfer', () => ({ transferDownload: mocks.transfer }));

const task = (id: string, status: DownloadTask['status'] = 'downloading'): DownloadTask => ({
  id, status, name: `${id}.txt`, size: 100, received: 20, createdAt: 1, message: '',
  source: { owner: 'desktop-local', deviceId: 'local', deviceName: 'PC', scope: 'computer', path: `${id}.txt` },
});

beforeEach(() => {
  vi.clearAllMocks(); mocks.records.clear(); mocks.active = []; mocks.pauseIds = [];
  mocks.onStore.mockReset();
  mocks.refresh.mockImplementation(async () => ({ tasks: [...mocks.records.values()],
    activeIds: mocks.active, pauseIds: mocks.pauseIds }));
  mocks.claim.mockResolvedValue(true); mocks.release.mockResolvedValue(undefined);
  mocks.pause.mockResolvedValue(undefined); mocks.transfer.mockResolvedValue(undefined);
});

it('keeps a retry runnable when the failure checkpoint takes longer than the retry interval', async () => {
  vi.useFakeTimers();
  try {
    const manager = new WebDownloadManager();
    manager.register({ owner: 'desktop-local', deviceId: 'local', deviceName: 'PC', ready: true, mode: 'direct',
      client: {} as never, files: {} as never });
    mocks.transfer.mockRejectedValueOnce(new Error('Network interrupted'));
    mocks.onStore.mockImplementation((value: DownloadTask) => {
      if (value.status === 'queued' && value.message) return new Promise(resolve => setTimeout(resolve, 1500));
    });
    const id = await manager.enqueue(task('slow-checkpoint').source);
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.transfer).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(mocks.transfer).toHaveBeenCalledTimes(2);
    expect(mocks.records.get(id)?.status).toBe('ready');
    expect(mocks.claim).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});

it('synchronizes every record kind and deletion while retaining active host progress', async () => {
  const local = new WebDownloadManager(); await local.initialize();
  const records = [task('file'), { ...task('browser'), browser: {
    id: 'engine', awaitingConfirmation: false, canResume: true } },
  { ...task('sync', 'completed'), sync: { result: { completedCount: 1 } } } as DownloadTask];
  records.forEach(value => mocks.records.set(value.id, value)); mocks.active = ['file'];
  await local.refresh(); expect(local.snapshot()).toEqual([records[1], records[0], records[2]]);
  mocks.records.set('file', { ...records[0], received: 100, status: 'ready' }); mocks.active = [];
  mocks.records.delete('browser'); await local.refresh();
  expect(local.snapshot().map(value => [value.id, value.status])).toEqual([['file', 'ready'], ['sync', 'completed']]);
  mocks.records.set('interrupted', task('interrupted')); await local.refresh();
  expect(local.snapshot().find(value => value.id === 'interrupted')?.status).toBe('paused');
});

it('does not schedule another view\'s queued task when its connection becomes available', async () => {
  const manager = new WebDownloadManager(); mocks.records.set('external', task('external', 'queued'));
  mocks.active = ['external']; await manager.refresh();
  manager.register({ owner: 'desktop-local', deviceId: 'local', deviceName: 'PC', ready: true, mode: 'direct',
    client: {} as never, files: {} as never });
  await Promise.resolve(); expect(mocks.claim).not.toHaveBeenCalled(); expect(mocks.transfer).not.toHaveBeenCalled();
});

it('keeps refresh single-flight and does not overwrite writes or removals made during a request', async () => {
  const a = task('a'), b = task('b'), c = task('c');
  const updated = { ...a, received: 70 };
  const merged = reconcileDownloads({ current: [updated, c], before: new Map([['a', a], ['b', b]]),
    snapshot: { tasks: [a, b], activeIds: [], pauseIds: [] }, protectedIds: new Set() });
  expect(merged).toEqual([updated, c]);
  let finish!: () => void;
  mocks.refresh.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({
    tasks: [], activeIds: [], pauseIds: [],
  }); }));
  const manager = new WebDownloadManager();
  const first = manager.refresh(), second = manager.refresh();
  expect(second).toBe(first); await vi.waitFor(() => expect(mocks.refresh).toHaveBeenCalledOnce());
  finish(); await first;
});

it('keeps one runnable installer when a host refresh observes its row during the native claim', async () => {
  const manager = new WebDownloadManager();
  const installer = { ...task('installer', 'queued'), website: 'https://example.test/installer' };
  registerManagedDownloads({ matches: task => task.website === installer.website,
    connected: () => true, run: async ({ task }) => ({ ...task, status: 'ready' }) });
  mocks.claim.mockImplementationOnce(async () => { await manager.refresh(); return true; });
  await manager.enqueueManaged(installer);
  await vi.waitFor(() => expect(manager.snapshot().map(task => task.status)).toEqual(['ready']));
});

it('waits for the host executor to stop before deleting its record', async () => {
  const manager = new WebDownloadManager(); mocks.records.set('file', task('file')); await manager.refresh();
  let release!: () => void;
  mocks.pause.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
  const removal = manager.remove('file'); await vi.waitFor(() => expect(mocks.pause).toHaveBeenCalledWith('file'));
  expect(mocks.records.has('file')).toBe(true); release(); await removal;
  expect(mocks.records.has('file')).toBe(false);
});

it('claims and releases a local transfer and honors a pause requested from another view', async () => {
  const manager = new WebDownloadManager();
  let running!: () => void;
  mocks.transfer.mockImplementationOnce(({ signal }: { signal: AbortSignal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true }); running();
  }));
  const started = new Promise<void>(resolve => { running = resolve; });
  manager.register({ owner: 'desktop-local', deviceId: 'local', deviceName: 'PC', ready: true, mode: 'direct',
    client: {} as never, files: {} as never });
  const id = await manager.enqueue(task('file').source); await started;
  expect(mocks.claim).toHaveBeenCalledWith(id); mocks.active = [id]; mocks.pauseIds = [id];
  await manager.receiveHostSnapshot({ tasks: [], activeIds: [], pauseIds: [] });
  expect(mocks.release).not.toHaveBeenCalled();
  await manager.receiveHostSnapshot({ tasks: [...mocks.records.values()], activeIds: mocks.active, pauseIds: mocks.pauseIds });
  await vi.waitFor(() => expect(mocks.release).toHaveBeenCalledWith(id));
  expect(mocks.records.get(id)?.status).toBe('paused');
});

it('stops a lost lease after reconnect without pausing or writing over the new executor', async () => {
  const manager = new WebDownloadManager();
  let running!: () => void;
  const started = new Promise<void>(resolve => { running = resolve; });
  const aborted = vi.fn();
  mocks.transfer.mockImplementationOnce(({ signal }: { signal: AbortSignal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => { aborted(); reject(signal.reason); }, { once: true }); running();
  }));
  manager.register({ owner: 'desktop-local', deviceId: 'local', deviceName: 'PC', ready: true, mode: 'direct',
    client: {} as never, files: {} as never });
  const before = manager.claimRevision;
  const id = await manager.enqueue(task('file').source); await started;
  const after = manager.claimRevision;
  const frame = { tasks: [{ ...task(id), received: 88 }], activeIds: [id], pauseIds: [], ownedIds: [] as string[] };
  await manager.receiveHostSnapshot(frame, before);
  await manager.receiveHostSnapshot({ ...frame, ownedIds: [id] }, after);
  expect(aborted).not.toHaveBeenCalled();
  mocks.onStore.mockClear();
  const stopped = manager.receiveHostSnapshot(frame, after);
  await Promise.resolve();
  const newer = { ...frame, tasks: [{ ...task(id), received: 96 }] };
  await Promise.all([stopped, manager.receiveHostSnapshot(newer, after)]);
  expect(aborted).toHaveBeenCalledOnce();
  expect(mocks.onStore).not.toHaveBeenCalled();
  expect(mocks.release).not.toHaveBeenCalled();
  expect(mocks.pause).not.toHaveBeenCalled();
  expect(manager.snapshot().find(record => record.id === id)?.received).toBe(96);
});

it('does not let a slow manual refresh replace a newer push', async () => {
  const manager = new WebDownloadManager();
  let resolve!: (snapshot: object) => void;
  mocks.refresh.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  const loading = manager.refresh();
  await vi.waitFor(() => expect(resolve).toBeTypeOf('function'));
  await manager.receiveHostSnapshot({ tasks: [task('new', 'ready')], activeIds: [], pauseIds: [] });
  resolve({ tasks: [task('stale')], activeIds: [], pauseIds: [] });
  await loading;
  expect(manager.snapshot().map(task => task.id)).toEqual(['new']);
});

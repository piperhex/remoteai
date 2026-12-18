// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { guiApi } from '../../../../../shared/conversation/api';
import type { Model } from '../../../../../shared/conversation/types';
import { GuiModelCatalog } from './modelCatalog';

vi.mock('../../../../../shared/conversation/api', () => ({ guiApi: { request: vi.fn() } }));

const model = (id: string): Model => ({ id, model: id, displayName: id, isDefault: true,
  defaultReasoningEffort: 'high', supportedReasoningEfforts: [{ reasoningEffort: 'high', description: '' }] });
const page = (...ids: string[]) => ({ data: ids.map(model), nextCursor: null });
const flush = () => vi.advanceTimersByTimeAsync(0);
function pending() {
  let resolve!: (value: ReturnType<typeof page>) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<ReturnType<typeof page>>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}
const queries = () => vi.mocked(guiApi.request).mock.calls.flatMap(([request]) =>
  request.operation === 'models' && request.discovery ? [request.discovery] : []);
const sources = () => queries().map(query => query.source);
function setup() {
  const accept = vi.fn(), failed = vi.fn(), timedOut = vi.fn();
  const catalog = new GuiModelCatalog({ ready: () => true, accept, failed, timedOut });
  catalog.setProviderSource(async () => ({ accountId: 'a' }));
  const official = pending(), admin = pending();
  vi.mocked(guiApi.request).mockImplementation(async request => {
    if (request.operation !== 'models' || !request.discovery) throw new Error('unexpected request');
    if (request.discovery.source === 'cancel') return null;
    return request.discovery.source === 'official' ? official.promise : admin.promise;
  });
  return { catalog, accept, failed, timedOut, official, admin };
}

beforeEach(() => { vi.useFakeTimers(); vi.resetAllMocks(); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

it('uses only the official list if it arrives before 30 seconds', async () => {
  const { catalog, official, accept } = setup();
  const refresh = catalog.invalidate();
  await vi.advanceTimersByTimeAsync(29_999);
  official.resolve(page('official'));
  await refresh;
  expect(accept).toHaveBeenCalledExactlyOnceWith([model('official')]);
  expect(sources()).toEqual(['official']);
  expect(vi.getTimerCount()).toBe(0);
});

it('cancels an upstream Provider on switch without using the official backup for it', async () => {
  const { catalog, official, accept } = setup();
  catalog.setProviderSource(async () => ({ accountId: 'provider', provider: true }));
  const previous = catalog.invalidate();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(sources()).toEqual(['provider']);
  await catalog.switchSource(async () => { catalog.setProviderSource(async () => ({ accountId: 'b' })); });
  await previous;
  official.resolve(page('new'));
  await catalog.ready();
  expect(sources()).toEqual(['provider', 'cancel', 'official']);
  expect(accept).toHaveBeenCalledExactlyOnceWith([model('new')]);
});

it('unblocks callers at the first usable backup and replaces it even after the old CLI timeout', async () => {
  const { catalog, official, admin, accept } = setup();
  const refresh = catalog.invalidate();
  const ready = catalog.ready();
  await vi.advanceTimersByTimeAsync(29_999);
  expect(sources()).toEqual(['official']);
  await vi.advanceTimersByTimeAsync(1);
  expect(sources()).toEqual(['official', 'admin']);
  expect(queries()[1].refreshId).toBe(queries()[0].refreshId);
  admin.resolve(page('backup'));
  await Promise.all([refresh, ready, catalog.recover()]);
  expect(accept).toHaveBeenCalledExactlyOnceWith([model('backup')]);
  const guard = catalog.guard();
  expect(guard()).toBe(true);
  await vi.advanceTimersByTimeAsync(109_999);
  official.resolve(page('official'));
  await flush();
  expect(guard()).toBe(false);
  expect(accept).toHaveBeenLastCalledWith([model('official')]);
  expect(sources()).toEqual(['official', 'admin']);
  expect(vi.getTimerCount()).toBe(0);
});

it.each(['empty', 'failure'])('immediately falls back on an early %s official result', async reason => {
  const { catalog, official, admin, accept } = setup();
  const refresh = catalog.invalidate();
  await flush();
  if (reason === 'failure') official.reject(new Error('offline'));
  else official.resolve(page());
  await flush();
  expect(sources()).toEqual(['official', 'admin']);
  admin.resolve(page('backup'));
  await refresh;
  expect(accept).toHaveBeenCalledExactlyOnceWith([model('backup')]);
  expect(vi.getTimerCount()).toBe(0);
});

it.each(['late', 'failed', 'empty'])('never overwrites a valid official response with a %s backup', async mode => {
  const { catalog, official, admin, accept } = setup();
  const refresh = catalog.invalidate();
  await vi.advanceTimersByTimeAsync(30_000);
  if (mode === 'failed') admin.reject(new Error('offline'));
  if (mode === 'empty') admin.resolve(page());
  await flush();
  expect(accept).not.toHaveBeenCalled();
  official.resolve(page('official'));
  await refresh;
  if (mode === 'late') admin.resolve(page('stale'));
  await flush();
  expect(accept).toHaveBeenCalledExactlyOnceWith([model('official')]);
  expect(vi.getTimerCount()).toBe(0);
});

it('keeps the successful backup usable on timeout, warns once and waits for an explicit retry', async () => {
  const { catalog, official, admin, accept, timedOut, failed } = setup();
  const refresh = catalog.invalidate();
  await vi.advanceTimersByTimeAsync(30_000);
  admin.resolve(page('backup'));
  await refresh;
  const valid = catalog.guard();
  await vi.advanceTimersByTimeAsync(109_999);
  expect(timedOut).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(timedOut).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('模型加载超时'));
  expect(failed).toHaveBeenLastCalledWith(expect.stringContaining('模型加载超时'));
  expect(catalog.timedOut).toBe(true);
  expect(valid()).toBe(true);
  expect(sources()).toEqual(['official', 'admin', 'cancel']);
  expect(queries()[2].refreshId).toBe(queries()[0].refreshId);
  official.resolve(page('stale'));
  await catalog.recover();
  await vi.advanceTimersByTimeAsync(180_000);
  expect(accept).toHaveBeenCalledExactlyOnceWith([model('backup')]);
  expect(queries()).toHaveLength(3);
  expect(vi.getTimerCount()).toBe(0);
  vi.mocked(guiApi.request).mockResolvedValueOnce(page('next'));
  await catalog.refresh();
  expect(catalog.timedOut).toBe(false);
  expect(accept).toHaveBeenLastCalledWith([model('next')]);
});

it('does not start another Admin read or accept late responses when both sources time out', async () => {
  const { catalog, official, admin, accept, timedOut } = setup();
  const failure = expect(catalog.invalidate()).rejects.toThrow('模型加载超时');
  await vi.advanceTimersByTimeAsync(140_000);
  await failure;
  expect(timedOut).toHaveBeenCalledOnce();
  await expect(catalog.recover()).rejects.toThrow('模型正在同步');
  admin.resolve(page('late'));
  official.resolve(page('late'));
  await vi.advanceTimersByTimeAsync(180_000);
  expect(accept).not.toHaveBeenCalled();
  expect(sources()).toEqual(['official', 'admin', 'cancel']);
  expect(vi.getTimerCount()).toBe(0);
});

it.each(['manual', 'switch'])('supersedes both outstanding reads on %s without waiting for them', async mode => {
  const { catalog, official, admin, accept, timedOut } = setup();
  const first = catalog.invalidate();
  await vi.advanceTimersByTimeAsync(30_000);
  const latest = pending();
  vi.mocked(guiApi.request).mockResolvedValueOnce(null).mockReturnValueOnce(latest.promise);
  const refresh = mode === 'manual' ? catalog.refresh() : catalog.switchSource(async () => {
    expect(sources()).toEqual(['official', 'admin', 'cancel']);
    catalog.setProviderSource(async () => ({ accountId: 'b' }));
  });
  await first;
  await flush();
  expect(sources()).toEqual(['official', 'admin', 'cancel', 'official']);
  expect(queries()[2].refreshId).toBe(queries()[0].refreshId);
  expect(queries()[3].refreshId).not.toBe(queries()[0].refreshId);
  expect(queries()[3].accountId).toBe(mode === 'manual' ? 'a' : 'b');
  latest.resolve(page('current'));
  await refresh;
  await catalog.ready();
  admin.resolve(page('wrong'));
  official.reject(new Error('obsolete'));
  await vi.advanceTimersByTimeAsync(180_000);
  expect(accept).toHaveBeenCalledExactlyOnceWith([model('current')]);
  expect(timedOut).not.toHaveBeenCalled();
  expect(queries()).toHaveLength(4);
});

it('still cancels the background official read after the backup has unblocked the composer', async () => {
  const { catalog, official, admin, accept, timedOut } = setup();
  const first = catalog.invalidate();
  await vi.advanceTimersByTimeAsync(30_000);
  admin.resolve(page('backup'));
  await first;
  vi.mocked(guiApi.request).mockResolvedValueOnce(null).mockResolvedValueOnce(page('current'));
  await catalog.refresh();
  official.resolve(page('obsolete'));
  await vi.advanceTimersByTimeAsync(180_000);
  expect(sources()).toEqual(['official', 'admin', 'cancel', 'official']);
  expect(accept.mock.calls).toEqual([[[model('backup')]], [[model('current')]]]);
  expect(timedOut).not.toHaveBeenCalled();
});

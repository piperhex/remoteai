import { afterEach, expect, it, vi } from 'vitest';
import { openDesktopDownload, revealDesktopDownload } from './openDownload';
import type { DownloadTask } from '../../../../shared/downloads/types';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(), isTauri: vi.fn(), content: vi.fn(), browser: vi.fn(), verify: vi.fn(),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke, isTauri: mocks.isTauri }));
vi.mock('../../../../shared/downloads/openDownload', () => ({
  openBrowserDownload: mocks.browser, verifiedDownloadContent: mocks.verify,
}));
vi.mock('../../../../shared/downloads/storage', () => ({ downloadContent: mocks.content }));
let nextId = 0;
const createTask = () => ({ id: `download-${++nextId}`, source: { owner: 'local' }, name: 'sample.msi',
  size: 5_000_000, createdAt: 1 } as DownloadTask);
const actions = () => mocks.invoke.mock.calls.filter(([command]) => command === 'download_file_action')
  .map(([, args]) => args.request);
function setup() {
  mocks.isTauri.mockReturnValue(true);
  mocks.content.mockResolvedValue(new Blob([new Uint8Array(5_000_000).fill(65)]));
  mocks.invoke.mockImplementation(async (command, args) => command === 'download_file_action'
    && ['begin', 'reuse'].includes(args.request.action) ? 'temporary-id' : null);
}
afterEach(() => vi.resetAllMocks());

it.each(['open', 'reveal'] as const)('streams completed bytes without rehashing before %s', async action => {
  setup();
  const task = { ...createTask(), manifest: { fileHash: 'a'.repeat(64) } } as DownloadTask;
  await (action === 'open' ? openDesktopDownload : revealDesktopDownload)(task);
  expect(mocks.content).toHaveBeenCalledWith(task);
  expect(mocks.verify).not.toHaveBeenCalled();
  expect(actions()).toEqual([
    { action: 'begin', name: 'sample.msi', size: 5_000_000 },
    { action, id: 'temporary-id' },
  ]);
  const writes = mocks.invoke.mock.calls.filter(([command]) => command === 'download_file_write');
  expect(writes.map(([, bytes]) => bytes.byteLength)).toEqual([4_194_304, 805_696]);
  expect(writes.every(([, bytes, options]) => bytes instanceof ArrayBuffer
    && new Uint8Array(bytes).every(value => value === 65)
    && options.headers['x-download-id'] === 'temporary-id')).toBe(true);
});

it('reuses the prepared file across repeated and concurrent open/reveal actions', async () => {
  setup();
  const task = createTask();
  await Promise.all([openDesktopDownload(task), revealDesktopDownload(task), openDesktopDownload(task)]);
  expect(mocks.content).toHaveBeenCalledTimes(1);
  expect(actions().map(request => request.action)).toEqual(['begin', 'open', 'reuse', 'reuse']);
  expect(actions().slice(2)).toEqual([
    { action: 'reuse', id: 'temporary-id', reveal: true },
    { action: 'reuse', id: 'temporary-id', reveal: false },
  ]);
});

it('rebuilds a missing or modified cached file, but isolates owners and file revisions', async () => {
  setup();
  const task = createTask();
  await openDesktopDownload(task);
  mocks.invoke.mockResolvedValueOnce(null);
  await revealDesktopDownload(task);
  expect(mocks.content).toHaveBeenCalledTimes(2);
  await openDesktopDownload({ ...task, revision: 'new-revision' });
  await openDesktopDownload({ ...task, source: { ...task.source, owner: 'other' } });
  expect(mocks.content).toHaveBeenCalledTimes(4);
});

it.each([openDesktopDownload, revealDesktopDownload])('cleans up failed writes and allows a retry', async perform => {
  setup();
  const task = createTask();
  mocks.invoke.mockResolvedValueOnce('temporary-id').mockRejectedValueOnce(new Error('full'));
  await expect(perform(task)).rejects.toThrow('full');
  expect(actions().map(request => request.action)).toEqual(['begin', 'cancel']);
  await perform(task);
  expect(actions().at(-1)).toEqual({ action: perform === openDesktopDownload ? 'open' : 'reveal', id: 'temporary-id' });
});

it('does not recopy the file after a cached shell launch fails', async () => {
  setup();
  const task = createTask();
  await openDesktopDownload(task);
  mocks.invoke.mockRejectedValueOnce(new Error('No application'));
  await expect(revealDesktopDownload(task)).rejects.toThrow('No application');
  expect(mocks.content).toHaveBeenCalledTimes(1);
  await revealDesktopDownload(task);
  expect(actions().at(-1)?.action).toBe('reuse');
});

it('cleans up a failed native publication', async () => {
  setup();
  mocks.invoke.mockImplementation(async (command, args) => {
    if (command === 'download_file_action' && args.request.action === 'open') throw new Error('Incomplete copy');
    return 'temporary-id';
  });
  await expect(openDesktopDownload(createTask())).rejects.toThrow('Incomplete copy');
  expect(actions().at(-1)?.action).toBe('cancel');
});

it('rejects corrupt storage and keeps the browser fallback outside Tauri', async () => {
  setup();
  const task = createTask();
  mocks.content.mockRejectedValue(new Error('corrupt'));
  await expect(openDesktopDownload(task)).rejects.toThrow('corrupt');
  await expect(revealDesktopDownload(task)).rejects.toThrow('corrupt');
  expect(mocks.invoke).not.toHaveBeenCalled();
  mocks.isTauri.mockReturnValue(false);
  await openDesktopDownload(task);
  expect(mocks.browser).toHaveBeenCalledWith(task);
  mocks.browser.mockClear();
  await expect(revealDesktopDownload(task)).rejects.toThrow('Local file manager unavailable');
  expect(mocks.invoke).not.toHaveBeenCalled();
  expect(mocks.browser).not.toHaveBeenCalled();
});

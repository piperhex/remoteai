import { beforeEach, expect, it, vi } from 'vitest';
import { WebDownloadManager } from '../../../../shared/downloads/manager';
import type { DownloadTask } from '../../../../shared/downloads/types';
import { mapDownloadReader, mapExportSource } from '../../../../shared/mind-map/exportDownloads';
import { displayText } from '../../../../shared/localization/messages';
import { maxRmindBytes } from '../../../../shared/mind-map/rmind';

vi.mock('antd-mobile', () => ({ Dialog: { confirm: vi.fn() } }));
const host = vi.hoisted(() => ({
  tasks: new Map<string, DownloadTask>(), files: new Map<string, Blob>(),
  beforeWrite: vi.fn(), transfer: vi.fn(),
}));
vi.mock('../../../../shared/downloads/backend', () => ({ downloadBackend: () => ({
  list: async () => [...host.tasks.values()],
  reset: async (task: DownloadTask) => { host.tasks.set(task.id, task); },
  refresh: async () => ({ tasks: [...host.tasks.values()], activeIds: [], pauseIds: [] }),
  write: async (task: DownloadTask, offset: number, file: Blob) => {
    await host.beforeWrite(task);
    if (offset || task.size !== file.size || !host.tasks.has(task.id)) throw Error('Invalid write');
    host.files.set(task.id, file);
    host.tasks.set(task.id, task);
  },
  remove: async (id: string) => { host.tasks.delete(id); host.files.delete(id); },
  transfer: host.transfer,
}) }));

const source = mapExportSource('alice', '开发计划.rmind', displayText);
const file = new Blob([new Uint8Array([0, 1, 254, 255])], { type: 'application/vnd.remoteai.rmind' });
beforeEach(() => {
  host.tasks.clear(); host.files.clear(); host.beforeWrite.mockReset(); host.transfer.mockReset();
});

it('preserves separate same-name exports offline and reopens the correct one after a restart', async () => {
  const downloads = new WebDownloadManager();
  const other = new Blob(['v2'], { type: file.type });
  const ids = await Promise.all([downloads.addExport(source, file), downloads.addExport(source, other)]);
  expect(new Set(ids).size).toBe(2);
  const reloaded = new WebDownloadManager();
  await reloaded.initialize();
  expect(reloaded.snapshot()).toHaveLength(2);
  await reloaded.open(ids[0], async task => {
    expect(task).toMatchObject({ status: 'completed', size: 4, received: 4, mimeType: file.type,
      source: { owner: 'alice', deviceId: 'mind-map', path: source.path } });
    expect(task.completedAt).toBeGreaterThanOrEqual(task.createdAt);
    const read = mapDownloadReader(task, async () => new Uint8Array(await host.files.get(task.id)!.arrayBuffer()));
    expect((await read(new AbortController().signal)).bytes).toEqual(new Uint8Array([0, 1, 254, 255]));
  });
  await reloaded.remove(ids[0]);
  expect(host.files.has(ids[0])).toBe(false);
  expect(await host.files.get(ids[1])!.text()).toBe('v2');
  expect(host.transfer).not.toHaveBeenCalled();
});

it('removes a failed native write and publishes exactly one record across a concurrent host refresh', async () => {
  const downloads = new WebDownloadManager();
  host.beforeWrite.mockImplementationOnce(async () => {
    await downloads.refresh();
    expect(downloads.snapshot()).toEqual([]);
    throw Error('Storage full');
  });
  await expect(downloads.addExport(source, file)).rejects.toThrow('Storage full');
  expect(downloads.snapshot()).toEqual([]);
  expect(host.tasks.size).toBe(0);
  expect(host.files.size).toBe(0);
  host.beforeWrite.mockImplementationOnce(() => downloads.refresh());
  const id = await downloads.addExport(source, file);
  expect(downloads.snapshot().map(value => [value.id, value.status])).toEqual([[id, 'completed']]);
});

it('rejects invalid exports and reserves the last history slot across simultaneous writes', async () => {
  const downloads = new WebDownloadManager();
  await expect(downloads.addExport({ ...source, path: '../file.rmind' }, file)).rejects.toThrow();
  await expect(downloads.addExport({ ...source, owner: '' }, file)).rejects.toThrow();
  await expect(downloads.addExport(source, new Blob())).rejects.toThrow();
  expect(host.tasks.size).toBe(0);
  const id = await downloads.addExport(source, file);
  const ready = host.tasks.get(id)!;
  for (let n = 0; n < 498; n++) host.tasks.set(String(n), { ...ready, id: String(n) });
  await downloads.refresh();
  const last = downloads.addExport(source, file);
  await expect(downloads.addExport(source, file)).rejects.toThrow('client.downloads.browser.limit');
  await last;
  expect(host.tasks.size).toBe(500);
});

it('rejects oversized, truncated and unrelated downloads before importing a map', async () => {
  const task = { name: source.path, source, size: 4 };
  const read = vi.fn(async () => new Uint8Array(2));
  const signal = new AbortController().signal;
  await expect(mapDownloadReader({ ...task, size: maxRmindBytes + 1 }, read)(signal))
    .rejects.toThrow('client.mindMap.mapFileTooLarge');
  await expect(mapDownloadReader({ ...task, source: { deviceId: 'other' } }, read)(signal))
    .rejects.toThrow('client.mindMap.mapFileType');
  expect(read).not.toHaveBeenCalled();
  await expect(mapDownloadReader(task, read)(signal)).rejects.toThrow('client.mindMap.fileError');
});

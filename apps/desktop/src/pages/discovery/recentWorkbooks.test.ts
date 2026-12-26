import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { WorkbookLibrary } from '../../../../../shared/workbooks/library';
import { RecentWorkbooks, remoteWorkbookSource, type WorkbookPreview } from '../../../../../shared/workbooks/recent';
import { maxWorkbookBytes } from '../../../../../shared/workbooks/format';
import { workbookTestStore } from './workbookTestStore';

const file = (path = 'D:/部门/预算.xlsx', source = 'local', revision = 1): WorkbookPreview => ({
  path, source, bytes: new Uint8Array([80, 75, 3, 4, 0, revision]), name: '预算.xlsx',
});

it('shares absolute references across conversations on the same computer only', () => {
  const source = (thread: string, device?: string, path = 'D:/sales.xlsx') =>
    remoteWorkbookSource(path, thread, device);
  expect(source('t1', 'pc')).toBe(source('t2', 'pc'));
  expect(source('t1', 'pc')).not.toBe(source('t1', 'pc2'));
  expect(source('t1')).not.toBe(source('t2'));
  expect(source('t1', 'pc', 'sales.xlsx')).not.toBe(source('t2', 'pc', 'sales.xlsx'));
});

it('keeps only the newest Windows path per source and preserves distinct paths and case on Unix', async () => {
  const disk = workbookTestStore();
  const recent = new RecentWorkbooks(disk.db, vi.fn());
  const latest = file('d:\\部门\\预算.XLSX', 'local', 9);
  await Promise.all([file(), file('/A/预算.xlsx'), file('/a/预算.xlsx'), file(undefined, 'host'), latest]
    .map((item, index) => recent.remember(item, index)));
  expect(recent.rows).toHaveLength(4);
  expect(disk.db.read).not.toHaveBeenCalled();
  const reopened = new RecentWorkbooks(disk.db, vi.fn());
  await reopened.refresh();
  const [row] = reopened.rows;
  expect(row).toMatchObject({ name: '预算', version: 2, sheet: 4 });
  expect((await reopened.read(row.id))?.bytes).toEqual(latest.bytes);
  await reopened.remove(row.id);
  expect(reopened.rows).toHaveLength(3);
  expect(disk.packages.has(row.id)).toBe(false);
  await reopened.remove();
  expect(disk.rows.size).toBe(0);
  expect(disk.packages.size).toBe(0);
});

it('limits recent packages by age and combined size and lets a queued clear win over a pending preview', async () => {
  const disk = workbookTestStore();
  const recent = new RecentWorkbooks(disk.db, vi.fn());
  for (let index = 0; index < 22; index++) await recent.remember(file(String(index)), index);
  expect(recent.rows.map(row => row.sheet)).toEqual(Array.from({ length: 20 }, (_, index) => 21 - index));
  expect(disk.packages.size).toBe(20);
  for (const row of disk.rows.values()) row.size = maxWorkbookBytes;
  await recent.remember(file('next'), 22);
  expect(recent.rows.map(row => row.sheet)).toEqual([22, 21, 20]);
  await Promise.all([recent.remember(file(), 1), recent.remove()]);
  expect(recent.rows).toEqual([]);
  expect(disk.packages.size).toBe(0);
});

it('moves a successfully reopened file to the top without rewriting its bytes or restoring cleared rows', async () => {
  const disk = workbookTestStore();
  const recent = new RecentWorkbooks(disk.db, vi.fn());
  await recent.remember(file('older.xlsx'), 0);
  await recent.remember(file('newer.xlsx'), 1);
  const [newer, older] = recent.rows;
  const bytes = disk.packages.get(older.id);
  await recent.reopened(older);
  expect(recent.rows.map(row => row.id)).toEqual([older.id, newer.id]);
  expect(disk.packages.get(older.id)).toBe(bytes);
  await recent.remember(file('newer.xlsx', 'local', 9), 2);
  const replaced = recent.rows[0];
  await recent.reopened(newer);
  expect(recent.rows[0]).toEqual(replaced);
  await recent.remove();
  await recent.reopened(replaced);
  expect(recent.rows).toEqual([]);
  expect(disk.packages.size).toBe(0);
});

it('applies editable changes even when recent metadata finishes refreshing first', async () => {
  const editable = workbookTestStore(), recent = workbookTestStore();
  const files = { pick: vi.fn(), save: vi.fn() };
  const library = new WorkbookLibrary({ store: editable.store, files, randomId: randomUUID, recentDb: recent.db });
  await library.refresh();
  const row = { id: randomUUID(), name: '预算', version: 1, sheet: 0, updated: 10 };
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  vi.spyOn(editable.store, 'list').mockImplementationOnce(async () => { await pending; return [row]; });
  const refresh = library.refresh();
  await library.recents!.remember(file(), 0);
  finish();
  await refresh;
  expect(library.rows).toEqual([row]);
  expect(library.recents!.rows).toHaveLength(1);
});

it('isolates cache failures and retries later without creating broken recent entries', async () => {
  const disk = workbookTestStore();
  const changed = vi.fn();
  const recent = new RecentWorkbooks(disk.db, changed);
  const write = vi.spyOn(disk.db, 'mutateBatch').mockRejectedValueOnce(new Error('quota'));
  await recent.remember({ ...file(), bytes: new Uint8Array([1, 2, 3, 4]) }, 0);
  expect(write).not.toHaveBeenCalled();
  await recent.remember(file(), 0);
  expect(changed).toHaveBeenCalledWith(true);
  expect(recent.rows).toEqual([]);
  await recent.remember(file(), 0);
  expect(changed).toHaveBeenLastCalledWith(false);
  expect(recent.rows).toHaveLength(1);
});

it('never writes previews or untrusted frame mutations to the editable store and copies only on request', async () => {
  const editable = workbookTestStore(), recent = workbookTestStore();
  const files = { pick: vi.fn(), save: vi.fn() };
  const library = new WorkbookLibrary({ store: editable.store, files, randomId: randomUUID, recentDb: recent.db });
  const original = file();
  await library.refresh();
  await library.recents!.remember(original, 1);
  const [row] = library.recents!.rows;
  expect(await library.copyForReference(row.id)).toEqual({ name: original.name, bytes: original.bytes });
  expect(files.save).not.toHaveBeenCalled();
  expect(library.current).toBeUndefined();
  await library.open(row.id);
  const { key, input } = library.session!;
  expect(input).toMatchObject({ preview: 'recent', bytes: original.bytes, sheet: 1 });
  library.receive({ type: 'opened', key, sheet: 1 });
  library.receive({ type: 'dirty', key });
  library.receive({ type: 'snapshot', key, revision: 9, sheet: 0, bytes: file('other', 'test', 7).bytes });
  await library.rename(row, 'changed');
  expect(await library.flush()).toBe(true);
  expect(library.saving).toBe(false);
  expect(library.stale).toBeUndefined();
  await library.exportFile(row.id);
  expect(files.save).toHaveBeenCalledWith(original.name, original.bytes);
  expect(editable.rows.size).toBe(0);
  await library.saveRecentCopy();
  const copy = library.session!;
  expect(copy.input.preview).toBeUndefined();
  expect(copy.info.id).not.toBe(row.id);
  library.receive({ type: 'opened', key: copy.key, sheet: 0 });
  await vi.waitFor(() => expect(editable.rows.size).toBe(1));
  await library.removeRecent();
  expect(library.session).toBe(copy);
  expect(editable.packages.get(copy.info.id)).toEqual(original.bytes);
  expect(recent.packages.size).toBe(0);
});

import { expect, it, vi } from 'vitest';
import { WorkbookLibrary } from '../../../../../shared/workbooks/library';
import { FileSession } from '../../../../../shared/workbooks/session';
import { editorEvent, preferences } from '../../../../../shared/workbooks/editorMessages';
import { checkFile, exportName, maxWorkbookBytes, workbookName, type WorkbookInfo,
  type WorkbookStore } from '../../../../../shared/workbooks/model';
import type { EditorCommand } from '../../../../../shared/workbooks/protocol';

const original = new Uint8Array([80, 75, 3, 4, 1]);
const changed = new Uint8Array([80, 75, 3, 4, 2]);
const info = (): WorkbookInfo => ({ id: 'a', name: 'Budget', sheet: 1, version: 3, updated: 2 });
const files = (name: string) => ({
  save: vi.fn(), pick: async () => ({ name, size: original.length, read: async () => original }),
});

function storage(write: WorkbookStore['write']): WorkbookStore {
  return { write, list: async () => [info()], read: async () => ({ info: info(), bytes: original }),
    remove: async () => true, removeBatch: async () => true };
}

function setup(write: WorkbookStore['write']) {
  const send = vi.fn<(message: EditorCommand) => void>();
  const issue = vi.fn(), update = vi.fn();
  const session = new FileSession('current', { info: info(), bytes: original }, {
    store: storage(write), send, issue, changed: update, copy: name => ({ ...info(), name: name + ' copy', id: 'b' }),
  });
  session.receive({ type: 'opened', key: 'current', sheet: 1 });
  return { session, send, issue, update };
}

const dirty = { key: 'current', type: 'dirty' } as const;
const snapshot = { key: 'current', type: 'snapshot', revision: 1, bytes: changed, sheet: 0 } as const;

it('uses the workbook store version guard and never writes a recent preview or an in-progress cell', async () => {
  const write = vi.fn(async () => true);
  const library = new WorkbookLibrary({ store: storage(write), randomId: () => 'new', files: files('Budget.xlsx') });
  await library.refresh();
  const signal = new AbortController().signal;
  const source = library.documentSource('a');
  const copy = await source.read(signal);
  expect(copy?.bytes).toEqual(original);
  expect(await library.documentSource('recent:path').read(signal)).toBeUndefined();
  expect(await copy?.replace(new Uint8Array([1, 2]))).toBe('invalid');
  expect(write).not.toHaveBeenCalled();
  write.mockResolvedValueOnce(false);
  expect(await copy?.replace(changed)).toBe('changed');
  await library.open('a');
  const key = library.session!.key;
  library.receive({ type: 'opened', key, sheet: 1 });
  library.receive({ type: 'draft', key, editing: true });
  expect(await source.read(signal)).toBeUndefined();
  expect(await copy?.replace(changed)).toBe('changed');
  library.receive({ type: 'draft', key, editing: false });
  expect(await copy?.replace(changed)).toBe('saved');
  expect(write).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'a', name: 'Budget', version: 4 }), changed);
  expect(library.session?.key).not.toBe(key);
  expect(library.session?.backup).toEqual(changed);
});

it('references the selected workbook row without downloading or opening it and flushes current edits', async () => {
  const disk = files('Budget.xlsx');
  const library = new WorkbookLibrary({ store: storage(async () => true), randomId: () => 'new', files: disk });
  await library.refresh();
  expect(await library.copyForReference('a')).toEqual({ name: 'Budget.xlsx', bytes: original });
  expect(library.current).toBeUndefined();
  await library.open('a');
  library.attach(message => {
    if (message.type === 'flush') library.receive({ ...snapshot, key: message.key, request: message.request });
  });
  library.receive({ type: 'opened', key: '1', sheet: 1 });
  library.receive({ ...dirty, key: '1' });
  expect(await library.copyForReference('a')).toEqual({ name: 'Budget.xlsx', bytes: changed });
  expect(disk.save).not.toHaveBeenCalled();
  expect(library.current?.id).toBe('a');
});

it('serializes writes, waits for the last input and deduplicates concurrent navigation flushes', async () => {
  let release!: () => void;
  const waiting = new Promise<boolean>(resolve => { release = () => resolve(true); });
  const write = vi.fn<WorkbookStore['write']>().mockReturnValueOnce(waiting).mockResolvedValue(true);
  const { session, send } = setup(write);
  session.receive(dirty);
  const leaving = session.flush();
  expect(session.flush()).toBe(leaving);
  const done = vi.fn();
  void leaving.then(done);
  session.receive({ ...snapshot, request: 1 });
  await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
  session.receive(dirty);
  release();
  await vi.waitFor(() => expect(send.mock.calls.filter(([message]) => message.type === 'flush')).toHaveLength(2));
  expect(done).not.toHaveBeenCalled();
  session.receive({ ...snapshot, revision: 2, bytes: original, request: 1 });
  expect(await leaving).toBe(true);
  expect(write.mock.calls.map(([meta]) => meta.version)).toEqual([4, 5]);
  expect(session.input).toMatchObject({ bytes: original, sheet: 0 });
  expect(session.saving).toBe(false);
});

it('saves an edited copy instead of overwriting concurrent changes and ignores stale editor events', async () => {
  const write = vi.fn<WorkbookStore['write']>().mockResolvedValueOnce(false).mockResolvedValue(true);
  const { session, issue } = setup(write);
  session.receive({ ...snapshot, key: 'previous' });
  session.receive(dirty);
  const flushed = session.flush();
  session.receive({ ...snapshot, request: 1 });
  expect(await flushed).toBe(true);
  expect(write.mock.calls.map(([meta]) => [meta.id, meta.version])).toEqual([['a', 4], ['b', 1]]);
  expect(session.info.name).toBe('Budget copy');
  expect(issue).toHaveBeenCalledWith('conflict');
});

it('keeps a current backup after a disk failure and excludes uncommitted or unserializable content', async () => {
  const { session, issue } = setup(async () => { throw new Error('quota'); });
  session.receive(dirty);
  const flushed = session.flush();
  session.receive({ ...snapshot, request: 1 });
  expect(await flushed).toBe(false);
  expect(session.saving).toBe(true);
  expect(session.backup).toEqual(changed);
  expect(issue).toHaveBeenCalledWith('saveFailed');
  session.receive({ type: 'draft', key: 'current', editing: true });
  expect(session.backup).toBeUndefined();
  session.receive({ type: 'draft', key: 'current', editing: false });
  session.receive(dirty);
  const next = session.flush();
  session.receive({ type: 'failed', reason: 'saveFailed', key: 'current', request: 2 });
  expect(await next).toBe(false);
  expect(session.backup).toBeUndefined();
});

it('does not switch away from a validation error, and never stores an invalid import', async () => {
  const write = vi.fn<WorkbookStore['write']>().mockResolvedValue(true);
  const store = storage(write);
  const library = new WorkbookLibrary({ store, randomId: () => 'new',
    files: files('ok.xlsx') });
  await library.refresh();
  await library.open('a');
  library.attach(message => {
    if (message.type === 'flush') {
      library.receive({ type: 'failed', key: message.key, request: message.request, reason: 'blocked' });
    }
  });
  library.receive({ type: 'opened', key: '1', sheet: 1 });
  expect(await library.copyForReference('a')).toBeUndefined();
  await library.create();
  await library.leave();
  expect(library.current?.id).toBe('a');
  expect(library.issue).toBe('blocked');
  const read = vi.fn();
  await library.importFile(async () => ({ name: 'macro.xlsm', size: 100, read }));
  expect(read).not.toHaveBeenCalled();
  expect(library.issue).toBe('fileType');
  expect(write).not.toHaveBeenCalled();
});

it('stores original imported bytes only after the editor has validated the package and active sheet', async () => {
  const write = vi.fn<WorkbookStore['write']>().mockResolvedValue(true);
  const library = new WorkbookLibrary({ store: storage(write), randomId: () => 'new',
    files: files('预算.XLSX') });
  await library.refresh();
  await library.importFile();
  expect(library.session?.input.sheet).toBeUndefined();
  expect(write).not.toHaveBeenCalled();
  library.receive({ type: 'failed', key: '1', reason: 'importFailed' });
  expect(library.current).toBeUndefined();
  await library.importFile();
  library.receive({ type: 'opened', key: '2', sheet: 2 });
  await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
  expect(write).toHaveBeenCalledWith(expect.objectContaining({ name: '预算', sheet: 2, version: 1 }), original);
});

it('unlocks a failed start and retries an import without persisting it before validation', async () => {
  const write = vi.fn<WorkbookStore['write']>().mockResolvedValue(true);
  const library = new WorkbookLibrary({ store: storage(write), randomId: () => 'new', files: files('预算.xlsx') });
  await library.refresh();
  await library.importFile();
  library.editorUnavailable();
  expect(library.locked).toBe(false);
  expect(library.current).toBeUndefined();
  await library.refresh();
  expect(library.issue).toBe('loadFailed');
  await library.retry();
  const send = vi.fn();
  library.attach(send);
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: 'open', name: '预算.xlsx', bytes: original }));
  library.editorUnavailable();
  expect(library.current?.id).toBe('new');
  expect(write).not.toHaveBeenCalled();
  library.receive({ type: 'opened', key: '1', sheet: 1 });
  await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
  expect(library.issue).toBeUndefined();
});

it('re-reads a saved workbook on startup retry and drops the pending retry when opening another workbook', async () => {
  const store = storage(vi.fn());
  const read = vi.spyOn(store, 'read');
  const library = new WorkbookLibrary({ store, randomId: () => 'new', files: files('input.xlsx') });
  await library.refresh();
  await library.open('a');
  library.editorUnavailable();
  read.mockResolvedValue({ info: { ...info(), version: 4 }, bytes: changed });
  await library.retry();
  expect(library.session?.input.bytes).toEqual(changed);
  expect(library.current?.version).toBe(4);
  library.editorUnavailable();
  await library.create();
  expect(library.current?.id).toBe('new');
  expect(library.issue).toBeUndefined();
  const list = vi.spyOn(store, 'list');
  await library.retry();
  expect(list).toHaveBeenCalledOnce();
  expect(read).toHaveBeenCalledTimes(2);
  expect(store.write).not.toHaveBeenCalled();
});

it('retries a failed import with the original bytes and waits for storage before leaving Discover', async () => {
  const write = vi.fn<WorkbookStore['write']>().mockRejectedValueOnce(new Error('quota')).mockResolvedValue(true);
  const library = new WorkbookLibrary({ store: storage(write), randomId: () => 'new',
    files: files('预算.xlsx') });
  await library.refresh();
  await library.importFile();
  library.attach(message => {
    if (message.type !== 'flush') return;
    library.receive({ type: 'snapshot', revision: 0, sheet: 1, key: message.key, request: message.request });
  });
  library.receive({ type: 'opened', key: '1', sheet: 1 });
  await vi.waitFor(() => expect(library.issue).toBe('saveFailed'));
  expect(library.session?.backup).toEqual(original);
  const exit = vi.fn();
  await library.leave(exit);
  expect(write).toHaveBeenCalledTimes(2);
  expect(write).toHaveBeenLastCalledWith(expect.objectContaining({ name: '预算', version: 1 }), original);
  expect(library.issue).toBeUndefined();
  expect(library.current).toBeUndefined();
  expect(exit).toHaveBeenCalledOnce();
});

it('checks file bounds, bridge messages, names and the four offline host catalogs', () => {
  const pick = { name: 'input.xlsx', size: maxWorkbookBytes, read: vi.fn() };
  expect(checkFile(pick)).toBeUndefined();
  expect(checkFile({ ...pick, size: pick.size + 1 })).toBe('tooLarge');
  expect(checkFile({ ...pick, name: '.xlsx' })).toBe('fileType');
  expect(exportName('CON')).toBe('_CON.xlsx');
  expect(workbookName('  a:b.XLSX ')).toBe('a_b');
  expect(editorEvent({ type: 'action', key: '1', action: 'navigate' })).toBeUndefined();
  expect(editorEvent({ ...snapshot, sheet: -1 })).toBeUndefined();
  expect(editorEvent({ ...snapshot, bytes: [1, 2] })).toMatchObject({ reason: 'saveFailed' });
  expect(editorEvent({ ...snapshot, bytes: 'UEsDBAE=' }, value => new Uint8Array(Buffer.from(value, 'base64'))))
    .toEqual({ ...snapshot, bytes: original });
  const names = new Set<string>();
  for (const language of ['zh', 'en', 'ru', 'ja'] as const) {
    const config = preferences(language, false, false, 1);
    names.add(config.labels.create);
    expect(JSON.stringify(config)).not.toContain('client.workbooks.');
  }
  expect(names.size).toBe(4);
});

import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { maxPresentationBytes } from '../../../../../shared/file-preview/office/format';
import { folderPreferences } from '../../../../../shared/library/preferences';
import { PresentationLibrary, presentationName } from '../../../../../shared/presentation/library';
import type { PresentationData, PresentationStore } from '../../../../../shared/presentation/store';

const legacy = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const original = new Uint8Array([80, 75, 3, 4, 1]);
const changed = new Uint8Array([80, 75, 3, 4, 2]);

function fixture() {
  const preferences = folderPreferences('presentations');
  const documents = new Map<string, PresentationData>();
  const store: PresentationStore = {
    list: async () => [...documents.values()].map(row => row.info),
    read: async id => documents.get(id),
    async write(info, bytes) {
      const before = documents.get(info.id);
      if ((before?.info.version ?? 0) !== info.version - 1) return false;
      documents.set(info.id, { info, bytes: bytes === undefined ? before!.bytes : bytes });
      return true;
    },
    async removeBatch(rows) {
      if (rows.some(({ id, version }) => documents.get(id)?.info.version !== version)) return false;
      for (const row of rows) documents.delete(row.id);
      return true;
    },
  };
  const start = (scope = 'alice') => new PresentationLibrary({ preferences, scope, randomId: randomUUID, store });
  return { documents, store, start, library: start() };
}

it.each(['new', 'legacy', 'dirty'])('flushes the %s presentation before sending a live reference', async kind => {
  const { library } = fixture();
  await library.refresh();
  if (kind === 'new') await library.create();
  else if (kind === 'legacy') await library.importFile('Report.ppt', legacy);
  else {
    await library.importFile('Report.pptx', original);
    library.editorChanged(true, 'Review.pptx');
  }
  const { id } = library.current!.info;
  const { signal } = new AbortController();
  const flush = vi.fn(async () => {
    const saved = await library.save(changed, 'Review.pptx');
    library.editorChanged(false);
    return saved;
  });
  expect(await library.copyForAgent(id, signal, async () => false)).toBeUndefined();
  const sent = await library.copyForAgent(id, signal, flush);
  expect(flush).toHaveBeenCalledOnce();
  expect(sent).toMatchObject({ name: 'Review.pptx', bytes: changed, source: { id } });
  expect((await library.copyForAgent(id, signal, flush))?.bytes).toEqual(changed);
  expect(flush).toHaveBeenCalledOnce();
  const snapshot = await sent!.source.read(signal);
  expect(await snapshot?.replace(legacy)).toBe('invalid');
  expect(await snapshot?.replace(original)).toBe('saved');
  expect(library.current?.bytes).toEqual(original);
  expect(library.editorKey).toBe(1);
  expect(await snapshot?.replace(changed)).toBe('changed');
});

it('protects unsaved edits, aborted reads and other open presentations from a late reply', async () => {
  const { library, documents } = fixture();
  await library.refresh();
  await library.importFile('A.pptx', original);
  const id = library.current!.info.id;
  const request = new AbortController();
  const source = library.documentSource(id);
  const snapshot = await source.read(request.signal);
  library.editorChanged(true, 'Pending');
  expect(await source.read(request.signal)).toBeUndefined();
  expect(await snapshot?.replace(changed)).toBe('changed');
  request.abort();
  library.editorChanged(false);
  expect(await snapshot?.replace(changed)).toBe('changed');
  expect(await library.copyForAgent(id, request.signal)).toBeUndefined();
  const { signal } = new AbortController();
  library.editorChanged(true);
  expect(await library.copyForAgent(id, signal, () => library.create())).toBeUndefined();
  const other = library.current;
  expect(library.editorDirty).toBe(false);
  expect(await (await source.read(signal))?.replace(changed)).toBe('saved');
  expect(documents.get(id)?.bytes).toEqual(changed);
  expect(library.current).toBe(other);
  expect(library.editorKey).toBe(0);
});

it('creates persistent, uniquely named blank decks without reading every file on startup', async () => {
  const { library, store, start } = fixture();
  const read = vi.spyOn(store, 'read');
  await library.refresh();
  expect(await library.create()).toBe(true);
  const first = library.current!;
  expect(first.bytes).toBeNull();
  expect(first.info.name).toBe('未命名演示文稿.pptx');
  await library.create();
  expect(library.current?.info.name).toBe('未命名演示文稿 (2).pptx');
  const restored = start();
  await restored.refresh();
  expect(restored.rows).toHaveLength(2);
  expect(read).not.toHaveBeenCalled();
  await restored.open(first.info.id);
  expect(restored.current).toEqual(first);
  await restored.open(first.info.id);
  expect(read).toHaveBeenCalledOnce();
  await restored.save(original);
  restored.close();
  expect(restored.current).toBeUndefined();
  await restored.open(first.info.id);
  expect(restored.current?.bytes).toEqual(original);
});

it('keeps an imported file stable in the editor and exports the latest saved revision', async () => {
  const { library } = fixture();
  await library.refresh();
  await library.importFile('Old.PPT', legacy);
  const { info } = library.current!;
  expect(await library.rename(info, 'Schedule.pptx')).toBe(true);
  expect(library.current?.info.name).toBe('Schedule.PPT');
  expect((await library.read(info.id))?.bytes).toBe(legacy);
  expect(await library.save(original, 'Schedule.PPT')).toBe(true);
  expect(await library.save(changed)).toBe(true);
  expect(library.current?.bytes).toBe(legacy);
  expect(library.rows).toEqual([{ ...info, name: 'Schedule.pptx', size: changed.length,
    version: 4, updated: expect.any(Number) }]);
  expect(await library.read(info.id)).toEqual({ info: library.current?.info, bytes: changed });
  library.close();
  expect(await library.open(info.id)).toBe(true);
  expect(library.current?.bytes).toBe(changed);
});

it('refuses invalid imports or snapshots without replacing the current file', async () => {
  const { library, documents } = fixture();
  await library.refresh();
  await library.create();
  const initial = library.current;
  expect(await library.importFile('test.pptx', new Uint8Array())).toBe(false);
  expect(await library.importFile('test.ppt', new Uint8Array([1, 2, 3]))).toBe(false);
  expect(await library.importFile('test.xlsx', original)).toBe(false);
  expect(await library.save(legacy)).toBe(false);
  expect(library.issue).toBe('invalid');
  expect(await library.importFile('huge.ppt', new Uint8Array(maxPresentationBytes + 1))).toBe(false);
  expect(library.issue).toBe('tooLarge');
  expect(library.current).toBe(initial);
  expect(documents.size).toBe(1);
  expect(presentationName(' .pptx ')).toBe('');
  expect(presentationName(' plan/2027 > 2026.ppt ')).toBe('plan_2027 _ 2026.pptx');
  expect(presentationName('con')).toBe('_con.pptx');
});

it('persists scoped folders and expansion without changing the editor on moves', async () => {
  const { library, start } = fixture();
  await library.refresh();
  const first = library.folders.create('Plans')!;
  const second = library.folders.create('Final', first)!;
  await library.importFile('schedule.pptx', original, first);
  const current = library.current!;
  const file = { id: current.info.id, kind: 'file' } as const;
  expect(library.folders.index.parent(file)).toBe(first);
  expect(library.move(file, second)).toBe(true);
  expect(library.current).toBe(current);
  expect(start().folders.index.parent(file)).toBe(second);
  expect(start().folders.expanded).toEqual(new Set([first, second]));
  expect(start('bob').folders.index.folders.size).toBe(0);
  expect(await library.remove(current.info)).toBe(true);
  expect(start().folders.index.parents.size).toBe(0);
  expect(library.current).toBeUndefined();
});

it('keeps an old editor open without overwriting a newer or removed file from a second window', async () => {
  const { library, start, documents } = fixture();
  await library.refresh();
  await library.importFile('old.pptx', original);
  const first = library.current!;
  const second = start();
  await second.refresh();
  await second.open(first.info.id);
  await second.save(changed, 'new.pptx');
  expect(await library.save(original)).toBe(false);
  expect(library.issue).toBe('changed');
  expect(library.rows[0].name).toBe('new.pptx');
  expect(library.current).toBe(first);
  expect(await library.rename(library.rows[0], 'old')).toBe(false);
  expect(await library.remove(library.rows[0])).toBe(false);
  expect(documents.get(first.info.id)?.bytes).toBe(changed);
  expect(await second.remove(second.rows[0])).toBe(true);
  library.notify();
  await library.refresh();
  expect(library.issue).toBe('changed');
  expect(library.rows).toHaveLength(0);
  expect(library.current).toBe(first);
  expect(await library.save(original)).toBe(false);
  expect(documents.size).toBe(0);
});

it('checks the exact folder contents and each file version before deleting anything', async () => {
  const { library, documents, start } = fixture();
  await library.refresh();
  const folder = library.folders.create('Drafts')!;
  await library.create(folder);
  const early = library.folderRemoval(folder)!;
  const child = library.folders.create('Archive', folder)!;
  await library.create(child);
  expect(await early.remove()).toBe(false);
  expect(library.issue).toBe('folderChanged');
  const before = library.folderRemoval(folder)!;
  const other = start();
  await other.refresh();
  await other.rename(library.rows.find(row => row.id !== library.current!.info.id)!, 'revised');
  expect(await before.remove()).toBe(false);
  expect(documents.size).toBe(2);
  expect(library.folders.index.folders.size).toBe(2);
  expect(await library.folderRemoval(folder)!.remove()).toBe(true);
  expect(library.current).toBeUndefined();
  expect(library.rows).toHaveLength(0);
  expect(documents.size).toBe(0);
  expect(start().folders.index.folders.size).toBe(0);
});

it('never leaves a phantom row or placement on storage failure and can retry', async () => {
  const { library, store } = fixture();
  vi.spyOn(store, 'list').mockRejectedValueOnce(new Error('unavailable'));
  await library.refresh();
  expect(library.loaded).toBe(false);
  expect(library.issue).toBe('loadFailed');
  await library.refresh();
  expect(library.issue).toBeUndefined();
  const id = library.folders.create('Plans')!;
  vi.spyOn(store, 'write').mockRejectedValueOnce(new Error('quota'));
  expect(await library.create(id)).toBe(false);
  expect(library.issue).toBe('saveFailed');
  expect(library.rows).toHaveLength(0);
  expect(library.folders.index.parents.size).toBe(0);
  expect(library.current).toBeUndefined();
  expect(await library.create(id)).toBe(true);
  expect(library.folders.index.parents.size).toBe(1);
});

it('shares one change subscription and ignores a slow list read that predates an insert', async () => {
  const { library, store, start } = fixture();
  const stop = vi.fn();
  const watch = vi.fn(() => stop);
  store.watch = watch;
  const first = library.subscribe(vi.fn());
  const second = library.subscribe(vi.fn());
  expect(watch).toHaveBeenCalledOnce();
  await library.refresh();
  let resume!: () => void;
  vi.spyOn(store, 'list').mockImplementationOnce(() => new Promise(resolve => { resume = () => resolve([]); }));
  const pending = library.refresh();
  const inserting = library.create();
  expect(await library.create()).toBe(false);
  expect(await inserting).toBe(true);
  resume();
  await pending;
  expect(library.rows).toHaveLength(1);
  const other = start();
  await other.refresh();
  await other.create();
  const [announce] = vi.mocked(store.watch).mock.calls[0];
  announce();
  await vi.waitFor(() => expect(library.rows).toHaveLength(2));
  first();
  expect(stop).not.toHaveBeenCalled();
  second();
  expect(stop).toHaveBeenCalledOnce();
});

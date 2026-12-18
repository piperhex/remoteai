import { expect, it, vi } from 'vitest';
import type { LibraryTree } from '../../../../../shared/library/tree';
import { MapLibrary, validMapName } from '../../../../../shared/mind-map/library';
import { legacyFile, workbookKey } from '../../../../../shared/mind-map/controller';
import { librarySession } from '../../../../../shared/mind-map/librarySession';
import { encodeBook } from '../../../../../shared/mind-map/workbook';
import type { MapReply, MapSync, MapTopic } from '../../../../../shared/mind-map/model';
import type { LoungeAttachmentManager } from '../../../../../shared/lounge/attachmentManager';

const fileId = '099454bf-c92c-4da8-939c-a8a2d22401a9';
const empty = (): MapReply => ({ document: null, replicas: {}, conflict: false, revision: 0 });
const node = (topic: string): MapTopic => ({ id: 'root', topic });
const saved = (tree: MapTopic) => JSON.stringify({ tree, dirty: false, revision: 1 });

function setup(sync?: Partial<MapSync>) {
  const data = new Map<string, string>();
  const write = vi.fn((key: string, value: string) => { data.set(key, value); });
  const create = (scope = 'alice') => new MapLibrary({
    ...sync, scope, newId: () => crypto.randomUUID(), device: 'pc', root: 'root',
    peers: {} as LoungeAttachmentManager, keys: () => [...data.keys()],
    write, read: key => data.get(key) ?? null, remove: key => { data.delete(key); },
    assets: { has: async () => false, read: async () => undefined, write: async () => {} },
  });
  return { data, write, create };
}

it('keeps legacy workbooks, attachments and independent sheets without crossing account scopes', async () => {
  const { data, create } = setup();
  const hash = 'a'.repeat(64);
  const photo = { name: 'image.png', hash, size: 18, mime: 'image/png' };
  const tree = encodeBook({ sheets: [
    { name: 'Plan', layout: 'right', root: { ...node('A'), files: [photo] } },
    { name: 'Status', layout: 'both', root: { id: 'second', topic: 'B' } },
  ] });
  data.set(workbookKey('alice'), saved(tree));
  data.set(workbookKey('bob'), saved(node('Private')));
  data.set(workbookKey('alice') + ':limits', '{}');
  const library = create();
  await library.refresh();
  expect(library.entries.map(c => c.file.id)).toEqual([legacyFile]);
  library.open(legacyFile);
  const first = library.current()!;
  first.activate('second');
  library.back();
  library.create('Launch');
  const second = library.current()!;
  second.edit(node('C'));
  const id = second.file.id!;
  library.back();
  library.create('Copy', legacyFile);
  const copy = library.current()!;
  expect(copy.file.active).toBe('second');
  expect(copy.topic('root')?.files).toEqual([photo]);
  copy.edit(node('changed'));
  expect(first.tree).toEqual(tree);
  expect(second.tree.topic).toBe('C');
  expect(library.current()).toBe(copy);
  const restart = create();
  await restart.refresh();
  expect(restart.current()).toBeUndefined();
  expect(restart.entries).toHaveLength(3);
  restart.open(legacyFile);
  expect(restart.current()?.tree).toEqual(tree);
  expect(restart.current()?.file.active).toBe('second');
  restart.back();
  restart.change(id, 'Renamed');
  expect(restart.entries.some(file => file.file.name === 'Renamed')).toBe(true);
  restart.change(id);
  expect(data.has(workbookKey('alice', id))).toBe(false);
  expect(restart.entries).toHaveLength(2);
  expect(data.get(workbookKey('bob'))).toEqual(saved(node('Private')));
});

it('fails closed on older servers, leaves extra files intact and uploads each to its own ID after upgrade',
  async () => {
    let upgraded = false;
    const cloud = new Map<string, MapTopic>([[legacyFile, node('legacy')]]);
    const exchange = vi.fn<MapSync['exchange']>(async input => {
      const id = input.fileId ?? legacyFile;
      if (input.document) cloud.set(id, input.document);
      return { ...empty(), document: cloud.get(id) ?? null, revision: 1 };
    });
    const { create } = setup({ exchange, listFiles: async () => upgraded
      ? { files: [{ id: legacyFile, revision: 1 }] } : {} });
    const library = create();
    await library.refresh();
    library.create('Second');
    const second = library.current()!;
    second.edit(node('draft'));
    await second.sync();
    expect(exchange).toHaveBeenCalledOnce();
    expect(second.file.dirty).toBe(true);
    expect(second.state.status).toBe('pending');
    second.close();
    library.back();
    expect(cloud.get(legacyFile)?.topic).toBe('legacy');
    upgraded = true;
    const restored = create();
    await restored.refresh();
    expect(cloud.get(second.file.id!)?.topic).toBe('draft');
    expect(cloud.get(legacyFile)?.topic).toBe('legacy');
    expect(restored.entries.every(file => !file.file.dirty)).toBe(true);
  });

it('syncs a directory without clearing inventories and keeps remote deletion conflicts local to the edited file',
  async () => {
    let removed = false;
    const entry = { id: fileId, revision: 1 };
    const exchange = vi.fn<MapSync['exchange']>(async input => {
      if (removed && input.fileId === fileId) return { ...empty(), revision: 2, conflict: true, deleted: true };
      return { ...empty(), revision: 1, name: 'Inbox', document: node('remote') };
    });
    const { create, data } = setup({ exchange, listFiles: async () => ({ files: [entry] }) });
    const library = create();
    await library.refresh();
    expect(exchange).not.toHaveBeenCalled();
    await Promise.all([library.prepare(fileId), library.prepare(fileId, true)]);
    expect(exchange).toHaveBeenCalledWith({ fileId, revision: 0, device: 'pc' });
    await library.refresh();
    expect(exchange).toHaveBeenCalledOnce();
    library.open(fileId);
    const file = library.current()!;
    file.edit(node('offline edit'));
    removed = true;
    await file.sync();
    expect(file.state).toMatchObject({ conflict: true, deletedConflict: true });
    expect(file.tree.topic).toBe('offline edit');
    file.resolve(false);
    file.close();
    expect(library.current()).toBeUndefined();
    expect(data.has(workbookKey('alice', fileId))).toBe(false);
  });

it('keeps edits made while a different file is being fetched, and never reuses either file ID', async () => {
  let finish!: (value: MapReply) => void;
  const exchange = vi.fn<MapSync['exchange']>(input => input.fileId === fileId
    ? new Promise(resolve => { finish = resolve; })
    : Promise.resolve({ ...empty(), document: input.document!, revision: 1 }));
  const { create } = setup({ exchange, listFiles: async () => ({ files: [{ id: fileId, revision: 1 }] }) });
  const library = create();
  await library.refresh();
  const loading = library.prepare(fileId);
  await vi.waitFor(() => expect(exchange).toHaveBeenCalledOnce());
  library.create('Local');
  const file = library.current()!;
  file.edit(node('local'));
  await file.sync();
  finish({ ...empty(), revision: 1, document: node('remote') });
  await loading;
  expect(library.current()?.tree.topic).toBe('local');
  expect(library.entries).toHaveLength(2);
  expect(file.file.id).not.toBe(fileId);
  file.close();
});

it('rejects malformed actions, reports failed storage and does not expose unsaved entries', () => {
  const { create, write } = setup();
  const library = create();
  const send = vi.fn();
  const session = librarySession({
    files: { library, send, download: vi.fn(), pick: vi.fn(), text: key => key },
    appearance: () => ({ dark: false, size: 14, text: key => key }) });
  const close = session.open();
  for (const name of ['', '   ', 'line\nbreak', 'a'.repeat(129), null]) expect(validMapName(name)).toBe(false);
  session.receive({ type: 'openFile', id: 'bad' });
  session.receive({ type: 'newFile', name: ' ' });
  expect(() => library.create(' ')).toThrow();
  write.mockImplementationOnce(() => { throw new Error('storage'); });
  session.receive({ type: 'newFile', name: 'new' });
  expect(write).not.toHaveBeenCalled();
  expect(() => library.create('new')).toThrow('storage');
  expect(library.current()).toBeUndefined();
  expect(library.entries).toHaveLength(0);
  close();
  session.receive({ type: 'newFile', name: 'ignored' });
  expect(library.entries).toHaveLength(0);
});

it('resumes the same independent document after an offline restart without passing it to the old endpoint',
  async () => {
    let online = false;
    const exchange = vi.fn<MapSync['exchange']>(async request => {
      if (!online) throw new Error('offline');
      return { ...empty(), revision: 1, name: request.name, document: request.document! };
    });
    const { create } = setup({ exchange, listFiles: async () => {
      if (!online) throw new Error('offline');
      return { files: [] };
    } });
    const first = create();
    await first.refresh();
    expect(first.status).toBe('offlineFiles');
    first.create('Trip');
    const original = first.current()!;
    original.edit(node('Paris'));
    await original.sync(false);
    expect(original.file.dirty).toBe(true);
    original.close();
    const restart = create();
    await restart.refresh();
    expect(restart.status).toBe('offlineFiles');
    restart.open(original.file.id!);
    const file = restart.current()!;
    online = true;
    await file.sync();
    expect(file.file.dirty).toBe(false);
    expect(file.state.status).toBe('synced');
    const writes = exchange.mock.calls.map(([request]) => request).filter(input => !!input.document);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ fileId: original.file.id, name: 'Trip', document: node('Paris') });
  });

it('drops a stale directory entry if the remote file is deleted before its first preview', async () => {
  const { create, data } = setup({
    listFiles: async () => ({ files: [{ id: fileId, name: 'Gone', revision: 1 }] }),
    exchange: async () => ({ ...empty(), deleted: true, revision: 2 }),
  });
  const library = create();
  await library.refresh();
  expect(library.entries).toHaveLength(1);
  await expect(library.prepare(fileId)).rejects.toThrow();
  expect(library.entries).toHaveLength(0);
  expect(data.has(workbookKey('alice', fileId))).toBe(false);
});

it('prioritizes opening over queued previews and downloads the chosen file exactly once', async () => {
  const ids = Array.from({ length: 6 }, () => crypto.randomUUID());
  const requests: string[] = [];
  const finish = new Map<string, () => void>();
  const { create } = setup({
    listFiles: async () => ({ files: ids.map(id => ({ id, revision: 1, name: id })) }),
    exchange: input => new Promise(resolve => {
      const id = input.fileId!;
      requests.push(id);
      finish.set(id, () => resolve({ ...empty(), revision: 1, document: node(id) }));
    }),
  });
  const library = create();
  await library.refresh();
  const previews = ids.map(id => library.prepare(id));
  await vi.waitFor(() => expect(requests).toEqual(ids.slice(0, 3)));
  const open = library.prepare(ids[5], true);
  finish.get(ids[0])!();
  await vi.waitFor(() => expect(requests).toEqual([ids[0], ids[1], ids[2], ids[5]]));
  finish.get(ids[5])!();
  expect((await open).tree.topic).toBe(ids[5]);
  finish.get(ids[1])!();
  await vi.waitFor(() => expect(requests).toHaveLength(6));
  finish.forEach(resolve => resolve());
  await Promise.all(previews);
  expect(new Set(requests).size).toBe(6);
  expect(requests).toHaveLength(6);
});

it('publishes an existing primary file name once when the service gains file support', async () => {
  const exchange = vi.fn<MapSync['exchange']>(async request => ({
    ...empty(), document: node('legacy'), revision: 2, name: request.name,
  }));
  const { data, create } = setup({ exchange, listFiles: async () => ({
    files: [{ id: legacyFile, revision: 1, name: '' }],
  }) });
  data.set(workbookKey('alice'), JSON.stringify({ tree: node('legacy'), revision: 1, name: 'First', dirty: false }));
  const library = create();
  await library.refresh();
  expect(exchange).toHaveBeenCalledOnce();
  expect(exchange.mock.calls[0][0]).toMatchObject({ fileId: legacyFile, revision: 1, name: 'First' });
  expect(library.entries[0].file.revision).toBe(2);
});

it('restores a nested legacy map and its copies without leaking folder state to other accounts', async () => {
  const { data, create } = setup();
  data.set(workbookKey('alice'), saved(node('Existing')));
  const library = create();
  await library.refresh();
  const top = library.folders.create('Plans')!;
  const child = library.folders.create('Launch', top)!;
  expect(library.move({ kind: 'folder', id: top }, child)).toBe(false);
  expect(library.move({ kind: 'file', id: legacyFile }, child)).toBe(true);
  library.open(legacyFile);
  library.create('Copy', legacyFile);
  const copy = library.current()!.file.id!;
  const restored = create();
  await restored.refresh();
  const { folders } = restored;
  expect(folders.index.parents).toEqual(new Map([[legacyFile, child], [copy, child]]));
  expect(folders.expanded).toEqual(new Set([top, child]));
  expect(create('bob').folders.index.folders.size).toBe(0);
  restored.change(copy);
  expect(folders.index.parents.has(copy)).toBe(false);
  restored.open(legacyFile);
  expect(restored.current()?.tree).toEqual(node('Existing'));
  restored.folderRemoval(top)!.remove();
  expect(restored.current()).toBeUndefined();
  expect(restored.entries).toEqual([]);
  expect(create().folders.index.tree.placements).toEqual([]);
  expect(data.has(workbookKey('alice'))).toBe(false);
});

it('preserves an unsaved topic on sidebar navigation and revalidates a pending branch deletion', async () => {
  const { create } = setup();
  const library = create();
  await library.refresh();
  const folder = library.folders.create('Drafts')!;
  library.create('First');
  const other = library.current()!.file.id!;
  library.create('Second', undefined, folder);
  const file = library.current()!;
  const pending = library.folderRemoval(folder)!;
  file.report(new Error(), true);
  expect(() => library.open(other)).toThrow('client.mindMap.unsavedMap');
  expect(() => library.create('Third')).toThrow('client.mindMap.unsavedMap');
  pending.remove();
  expect(library.notice).toBe('folderUnavailable');
  file.edit(node('Recovered'));
  pending.remove();
  expect(library.notice).toBe('folderChanged');
  expect(library.current()).toBe(file);
  expect(library.entries).toHaveLength(2);
  file.close();
});

it('does not delete any map in a folder when another tab saved an offline edit', async () => {
  const { create } = setup();
  const first = create();
  await first.refresh();
  const folder = first.folders.create('Drafts')!;
  first.create('One', undefined, folder);
  first.create('Two', undefined, folder);
  const id = first.current()!.file.id!;
  const pending = first.folderRemoval(folder)!;
  const second = create();
  await second.refresh();
  second.open(id);
  second.current()!.edit(node('Edited in another window'));
  second.current()!.close();
  pending.remove();
  expect(first.notice).toBe('folderChanged');
  const restored = create();
  await restored.refresh();
  expect(restored.folders.index.parents.size).toBe(2);
  expect(restored.entries).toHaveLength(2);
  restored.open(id);
  expect(restored.current()!.tree).toEqual(node('Edited in another window'));
});

it('rolls back earlier tombstones when storing the next map in a branch fails', async () => {
  const { write, create } = setup();
  const library = create();
  await library.refresh();
  const folder = library.folders.create('Archive')!;
  library.create('One', undefined, folder);
  library.create('Two', undefined, folder);
  const current = library.current();
  const oldWrite = write.getMockImplementation()!;
  write.mockImplementationOnce(oldWrite).mockImplementationOnce(() => { throw new Error('full'); });
  library.folderRemoval(folder)!.remove();
  expect(library.status).toBe('storage');
  expect(library.current()).toBe(current);
  const restored = create();
  await restored.refresh();
  expect(restored.entries).toHaveLength(2);
  expect(restored.folders.index.parents.size).toBe(2);
});

it('keeps folder-only edits on old servers, then publishes them separately and protects uncached files', async () => {
  let updated = false;
  const files = [{ id: fileId, name: 'Draft', revision: 1 }];
  let tree: LibraryTree = { revision: 0, folders: [], placements: [] };
  const putTree = vi.fn<NonNullable<MapSync['putTree']>>(async draft => {
    tree = { ...draft, revision: draft.revision + 1 };
    return { tree, conflict: false };
  });
  const sync = { exchange: vi.fn(async () => empty()), putTree,
    listFiles: async () => updated ? { files, tree } : { files } };
  const library = setup(sync).create();
  await library.refresh();
  const folder = library.folders.create('Archive')!;
  library.move({ kind: 'file', id: fileId }, folder);
  await library.refresh();
  expect(library.notice).toBe('folderLocal');
  expect(putTree).not.toHaveBeenCalled();
  updated = true;
  await library.refresh();
  expect(putTree).toHaveBeenCalledOnce();
  expect(library.folders.dirty).toBe(false);
  expect(library.notice).toBeUndefined();
  const phone = setup(sync).create();
  await phone.refresh();
  expect(phone.folders.index.parents.get(fileId)).toBe(folder);
  expect(phone.folders.expanded.size).toBe(0);
  phone.folderRemoval(folder)!.remove();
  expect(phone.notice).toBe('folderUnavailable');
  expect(phone.entries).toHaveLength(1);
  expect(sync.exchange).not.toHaveBeenCalled();
});

it('does not publish a pending folder move after the account was detached during a refresh', async () => {
  let finish!: (value: unknown) => void;
  const putTree = vi.fn();
  const library = setup({ exchange: async () => empty(), putTree,
    listFiles: () => new Promise(resolve => { finish = resolve; }) }).create();
  const disconnect = library.connect();
  library.folders.create('Local plan');
  const refresh = library.refresh();
  disconnect();
  finish({ files: [], tree: { revision: 0, folders: [], placements: [] } });
  await refresh;
  expect(putTree).not.toHaveBeenCalled();
  expect(library.folders.dirty).toBe(true);
});

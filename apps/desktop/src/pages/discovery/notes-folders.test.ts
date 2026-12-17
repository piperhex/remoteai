import { randomUUID } from 'node:crypto';
import { unzipSync } from 'fflate';
import JSZip from 'jszip';
import { afterEach, expect, it, vi } from 'vitest';
import { NoteLibrary } from '../../../../../shared/notes/library';
import { notePreferences } from '../../../../../shared/notes/preferences';
import { folderDownloadSource } from '../../../../../shared/notes/markdownFiles';
import { exportFolder } from '../../../../../shared/notes/folderArchive';
import { emptyTree, readTree, rootFolder, type NoteTree } from '../../../../../shared/notes/tree';
import { mergeTree } from '../../../../../shared/notes/mergeTree';
import type { NoteChange, NoteDirectory, NoteEntry, NoteRecord } from '../../../../../shared/notes/model';

const disconnect: (() => void)[] = [];
afterEach(() => { disconnect.splice(0).forEach(stop => stop()); });

class Directory implements NoteDirectory {
  entries = new Map<string, NoteEntry>();
  tree = emptyTree();
  list = async () => structuredClone({ entries: [...this.entries.values()], tree: this.tree });
  put = vi.fn(async (id: string, change: NoteChange) => {
    const entry = { ...change, id, modified: Date.now(), revision: change.revision + 1 };
    this.entries.set(id, entry);
    return { conflict: false, entry };
  });
  putTree = vi.fn(async (tree: NoteTree) => {
    if (tree.revision !== this.tree.revision) return { conflict: true, tree: this.tree };
    this.tree = readTree({ ...tree, revision: tree.revision + 1 });
    return { conflict: false, tree: this.tree };
  });
}

function fixture(directory?: NoteDirectory) {
  const saved = new Map<string, string>();
  const data = new Map<string, NoteRecord>();
  const preferences = notePreferences({
    getItem: key => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value),
    removeItem: key => saved.delete(key),
  });
  const peers = { bindNoteSource: () => () => {}, openReader: vi.fn(async () => { throw new Error('offline'); }) };
  const store = {
    list: async () => [...data.values()],
    read: async (id: string) => data.get(id),
    write: async (records: NoteRecord[]) => { for (const row of records) data.set(row.id, structuredClone(row)); },
  };
  function start(scope = 'alice') {
    const library = new NoteLibrary({ directory, peers, preferences, store, scope, newId: randomUUID });
    disconnect.push(library.connect());
    return library;
  }
  return { start, library: start(), saved, peers };
}

const folder = (id: string) => ({ kind: 'folder', id } as const);
const note = (id: string) => ({ kind: 'note', id } as const);
const doc = (title: string, markdown: string) => ({ title, markdown });
const signal = () => new AbortController().signal;

it('persists nested folders and expansion per account, keeping moves independent of the editor', async () => {
  const { library, start } = fixture();
  await library.load();
  const { folders } = library;
  const a = folders.create(' Trips ')!;
  const b = folders.create('North', a)!;
  const c = folders.create('Photos')!;
  expect(folders.create('trips')).toBeUndefined();
  expect(folders.create('   ')).toBeUndefined();
  expect(folders.create('Invalid', randomUUID())).toBeUndefined();
  expect(library.move(folder(a), b)).toBe(false);
  expect(library.move(folder(b), b)).toBe(false);
  expect(library.move(folder(b), a)).toBe(false);
  expect(library.move(folder(b), c)).toBe(true);
  expect(library.move(folder(b), rootFolder)).toBe(true);
  library.createIn(b, [doc('Title', 'unchanged')]);
  const id = library.active!;
  const key = library.editorKey;
  expect(library.move(note(id), a)).toBe(true);
  expect(library.move(note(id), rootFolder)).toBe(true);
  expect(library.move(note(id), a)).toBe(true);
  expect(library.active).toBe(id);
  expect(library.editorKey).toBe(key);
  expect(library.selected?.draft?.markdown).toBe('unchanged');
  expect(folders.rename(c, 'Trips')).toBe(false);
  expect(folders.rename(a, 'Travel')).toBe(true);
  folders.setExpanded([b]);
  const resumed = start();
  expect(resumed.folders.expanded).toEqual(new Set([b]));
  expect(resumed.folders.index.tree).toEqual(folders.index.tree);
  expect(start('bob').folders.index.tree).toEqual(emptyTree());
  expect(start('bob').folders.expanded.size).toBe(0);
  folders.setExpanded([]);
  expect(start().folders.expanded.size).toBe(0);
});

it('keeps both edits when a second local window saves before receiving the storage event', async () => {
  const { library, start } = fixture();
  const second = start();
  const firstId = library.folders.create('Trips')!;
  const secondId = second.folders.create('Reading')!;
  expect(library.folders.rename(firstId, 'Travel')).toBe(true);
  const restored = start().folders;
  expect(restored.index.folders.get(firstId)?.title).toBe('Travel');
  expect(restored.index.folders.get(secondId)?.title).toBe('Reading');
  expect(restored.expanded).toEqual(new Set([firstId, secondId]));
});

it('deletes only the confirmed subtree and rejects membership and body changes after confirmation', async () => {
  const { library } = fixture();
  await library.load();
  const a = library.folders.create('Trips')!;
  const b = library.folders.create('North', a)!;
  library.createIn(b, [doc('Title', 'first'), doc('Title', 'second')]);
  const previous = library.contents(a)!;
  library.edit({ markdown: 'revised' });
  library.removeFolder(previous);
  expect(library.notice).toBe('folderChanged');
  const updated = library.contents(a)!;
  library.createIn(a, [doc('Later', '')]);
  library.removeFolder(updated);
  expect(library.entries()).toHaveLength(3);
  library.createIn('', [doc('Keep', 'outside')]);
  const keep = library.active;
  library.removeFolder(library.contents(a)!);
  expect(library.active).toBe(keep);
  expect(library.entries().map(row => row.id)).toEqual([keep]);
  expect(library.folders.index.folders.size).toBe(0);
  expect(library.folders.expanded.size).toBe(0);
  const last = library.folders.create('Last')!;
  library.createIn(last);
  library.removeFolder(library.contents(last)!);
  expect(library.active).toBeUndefined();
});

it('syncs only names and IDs and never changes an individual note revision for a move', async () => {
  const cloud = new Directory();
  const { library } = fixture(cloud);
  await library.refresh();
  library.createIn('', [doc('Title', 'private body')]);
  const id = library.active!;
  await library.refresh();
  const parent = library.folders.create('Top')!;
  const child = library.folders.create('Nested', parent)!;
  library.move(note(id), child);
  await library.refresh();
  expect(cloud.put).toHaveBeenCalledOnce();
  expect(cloud.putTree).toHaveBeenCalledOnce();
  expect(JSON.stringify(cloud.tree)).not.toMatch(/private body|salt|markdown|expanded|Title|versionKey/);
  const second = fixture(cloud);
  await second.library.refresh();
  expect(second.library.folders.index.parent(note(id))).toBe(child);
  expect(second.library.folders.expanded.size).toBe(0);
  expect(second.peers.openReader).not.toHaveBeenCalled();
  second.library.move(note(id), rootFolder);
  await second.library.refresh();
  await library.refresh();
  expect(library.folders.index.parents.size).toBe(0);
  expect(cloud.put).toHaveBeenCalledOnce();
  expect(library.folders.expanded).toEqual(new Set([parent, child]));
  second.library.removeFolder(second.library.contents(parent)!);
  await second.library.refresh();
  await library.refresh();
  expect(library.entries()).toHaveLength(1);
  expect(library.folders.expanded.size).toBe(0);
});

it('retains offline changes against a legacy directory and merges them with another device on upgrade', async () => {
  const cloud = new Directory();
  const legacy: NoteDirectory = { list: async () => ({ entries: [] }), put: cloud.put };
  const { library, start } = fixture(legacy);
  await library.refresh();
  const a = library.folders.create('North')!;
  await library.refresh();
  const remote = fixture(cloud).library;
  await remote.refresh();
  const b = remote.folders.create('South')!;
  await remote.refresh();
  Object.assign(legacy, { list: cloud.list, putTree: cloud.putTree });
  const resumed = start();
  await resumed.refresh();
  expect(resumed.folders.index.folders.has(a)).toBe(true);
  expect(resumed.folders.index.folders.has(b)).toBe(true);
  expect(cloud.tree.folders).toHaveLength(2);
  await resumed.refresh();
  expect(cloud.tree.revision).toBe(2);
});

it('keeps a later rename if the create acknowledgement is lost before restart', async () => {
  const cloud = new Directory();
  const { library, start } = fixture(cloud);
  await library.refresh();
  const id = library.folders.create('Original')!;
  const save = cloud.putTree.getMockImplementation()!;
  cloud.putTree.mockImplementationOnce(async tree => {
    await save(tree);
    library.folders.rename(id, 'Updated');
    throw new Error('lost response');
  });
  await library.refresh();
  expect(library.offline).toBe(true);
  const restored = start();
  await restored.refresh();
  expect(cloud.tree.folders).toEqual([{ title: 'Updated', id, parentId: '' }]);
  expect(restored.folders.index.tree).toEqual(cloud.tree);
  expect(cloud.tree.revision).toBe(2);
});

it('keeps another window’s local rename when an earlier write finishes', async () => {
  const cloud = new Directory();
  const { library, start } = fixture(cloud);
  await library.refresh();
  const id = library.folders.create('Draft')!;
  const save = cloud.putTree.getMockImplementation()!;
  cloud.putTree.mockImplementationOnce(async tree => {
    const other = start();
    expect(other.folders.rename(id, 'Final')).toBe(true);
    return save(tree);
  });
  await library.refresh();
  expect(library.folders.index.folders.get(id)?.title).toBe('Final');
  await library.refresh();
  expect(cloud.tree.folders[0].title).toBe('Final');
  expect(start().folders.index.tree).toEqual(cloud.tree);
});

it('rebases changes made during a successful write and a revision conflict on another device', async () => {
  const cloud = new Directory();
  const { library } = fixture(cloud);
  await library.refresh();
  const id = library.folders.create('Travel')!;
  const save = cloud.putTree.getMockImplementation()!;
  cloud.putTree.mockImplementationOnce(async tree => {
    library.folders.rename(id, 'Travel 2026');
    return save(tree);
  });
  await library.refresh();
  expect(library.folders.index.folders.get(id)?.title).toBe('Travel 2026');
  const other = { title: 'Other', id: randomUUID(), parentId: '' };
  cloud.putTree.mockImplementationOnce(async tree => {
    await save({ ...cloud.tree, folders: [...cloud.tree.folders, other] });
    return save(tree);
  });
  await library.refresh();
  expect(library.folders.index.folders.has(other.id)).toBe(true);
  await library.refresh();
  expect(cloud.tree.folders).toEqual([{ title: 'Travel 2026', id, parentId: '' }, other]);
  expect(cloud.tree.revision).toBe(3);
});

it('rejects corrupt trees and repairs a cycle produced by independent moves', () => {
  const a = { id: randomUUID(), title: 'One', parentId: '' };
  const b = { id: randomUUID(), title: 'Two', parentId: '' };
  const base = { ...emptyTree(), folders: [a, b] };
  for (const folders of [[a, a], [a, { ...b, parentId: b.id }], [{ ...a, parentId: b.id }],
    [{ ...a, parentId: b.id }, { ...b, parentId: a.id }], [a, { ...b, title: 'One' }]]) {
    expect(() => readTree({ ...base, folders })).toThrow();
  }
  const merged = mergeTree({ base,
    local: { ...base, folders: [{ ...a, parentId: b.id }, b] },
    remote: { ...base, folders: [a, { ...b, parentId: a.id }] } });
  expect(merged.conflict).toBe(true);
  expect(readTree(merged.tree).folders).toHaveLength(2);
});

it('builds a portable, relative ZIP including empty files, duplicate names and empty subfolders', async () => {
  const { library } = fixture();
  await library.load();
  const top = library.folders.create('Travel')!;
  const nested = library.folders.create('周末', top)!;
  const deep = library.folders.create('照片', nested)!;
  library.folders.create('Empty', top);
  library.createIn(top, [doc('README', 'one'), doc('Readme.md', 'two'), doc('CON', '')]);
  library.createIn(deep, [doc('清单', '中文 📝\r\n'), doc('hello', 'x'.repeat(300000))]);
  library.createIn('', [doc('Ignore', 'outside')]);
  const key = library.editorKey;
  const archive = await exportFolder(library, library.contents(top)!, signal());
  const zip = await JSZip.loadAsync(archive, { checkCRC32: true });
  expect(Object.keys(zip.files).sort()).toEqual([
    'README.md', 'Readme (2).md', '_CON.md', '周末/', '周末/照片/', '周末/照片/清单.md', '周末/照片/hello.md', 'Empty/',
  ].sort());
  expect(await zip.file('周末/照片/清单.md')!.async('string')).toBe('中文 📝\r\n');
  expect(await zip.file('周末/照片/hello.md')!.async('string')).toBe('x'.repeat(300000));
  expect(await zip.file('_CON.md')!.async('string')).toBe('');
  expect(await zip.file('README.md')!.async('string')).toBe('one');
  expect(await zip.file('Readme (2).md')!.async('string')).toBe('two');
  expect(folderDownloadSource('account', 'Travel').path).toBe('Travel.zip');
  expect(library.editorKey).toBe(key);
});

it('sanitizes unsafe archive paths and deduplicates after UTF-8 truncation', async () => {
  const { library } = fixture();
  await library.load();
  const top = library.folders.create('../Home')!;
  expect(unzipSync(await exportFolder(library, library.contents(top)!, signal()))).toEqual({});
  const first = library.folders.create('a/b', top)!;
  const second = library.folders.create('a\\b', top)!;
  const long = '图'.repeat(128);
  library.createIn(first, [doc(long, 'a'), doc(long, 'b')]);
  library.createIn(second, [doc('../escape', 'c')]);
  const zip = await JSZip.loadAsync(await exportFolder(library, library.contents(top)!, signal()));
  const names = Object.keys(zip.files);
  expect(names).toHaveLength(5);
  expect(names).toContain('a_b (2)/_escape.md');
  expect(names.every(name => !name.includes('..') && name.split('/').every(part => Buffer.byteLength(part) <= 255)))
    .toBe(true);
});

it('stops ZIP export for missing remote bodies, aborted requests and changed snapshots', async () => {
  const cloud = new Directory();
  const id = randomUUID();
  cloud.entries.set(id, { id, title: 'Other device', versionKey: 'a'.repeat(64),
    modified: Date.now(), revision: 1, deleted: false });
  const { library, peers } = fixture(cloud);
  await library.refresh();
  const folderId = library.folders.create('Shared')!;
  library.move(note(id), folderId);
  const snapshot = library.contents(folderId)!;
  await expect(exportFolder(library, snapshot, signal())).rejects.toMatchObject({ issue: 'folderUnavailable' });
  expect(peers.openReader).toHaveBeenCalledOnce();
  const controller = new AbortController();
  controller.abort();
  await expect(exportFolder(library, snapshot, controller.signal)).rejects.toThrow();
  expect(peers.openReader).toHaveBeenCalledOnce();
  library.move(note(id), '');
  const empty = library.contents(folderId)!;
  library.createIn(folderId);
  await expect(exportFolder(library, empty, signal())).rejects.toThrow();
});

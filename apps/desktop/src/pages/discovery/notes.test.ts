import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { editorMessage } from '../../../../../shared/notes/document';
import { NoteLibrary } from '../../../../../shared/notes/library';
import { notePreferences } from '../../../../../shared/notes/preferences';
import { defaultShortcuts, isNoteShortcuts } from '../../../../../shared/notes/shortcuts';
import { currentCopy, maxNoteBytes, parseDirectory, versionId,
  type NoteChange, type NoteCopy, type NoteEntry, type NoteOptions, type NoteRecord,
} from '../../../../../shared/notes/model';
import { publishedFields, reconcile } from '../../../../../shared/notes/reconcile';
import { bindNotes, fitsTransfer, receiveNote } from '../../../../../shared/notes/transfer';

const disconnect: (() => void)[] = [];
afterEach(() => { disconnect.splice(0).forEach(stop => stop()); });

const draft = (markdown = 'private'): NoteCopy => ({
  markdown, salt: randomUUID(), revision: 0, modified: 1, title: 'Plan', deleted: false,
});
const entry = (copy: NoteCopy, revision = 1, id = randomUUID().toString()): NoteEntry =>
  ({ ...publishedFields(copy), id, revision, modified: 42 });

it('writes the referenced note by ID without selecting another same-title document', async () => {
  const one = randomUUID(), two = randomUUID();
  const { library, data } = fixture([{ id: one, draft: draft() }, { id: two, draft: draft() }]);
  await library.load();
  await library.open(two);
  const source = library.documentSource(one);
  const copy = await source.read(new AbortController().signal);
  expect(copy?.bytes).toBe('private');
  expect(await copy?.replace(Buffer.from('updated'))).toBe('saved');
  expect(data.get(one)?.draft?.markdown).toBe('updated');
  expect(data.get(two)?.draft?.markdown).toBe('private');
  expect(library.active).toBe(two);
  expect(await copy?.replace(Buffer.from('replay'))).toBe('changed');
});

it('does not overwrite a note edited after reading or show a failed write as an edit', async () => {
  const id = randomUUID();
  const { library, store } = fixture([{ id, draft: draft() }]);
  await library.load();
  await library.open(id);
  const source = library.documentSource(id);
  const signal = new AbortController().signal;
  const before = await source.read(signal);
  library.edit({ markdown: 'latest' });
  expect(await before?.replace(Buffer.from('stale'))).toBe('changed');
  const latest = await source.read(signal);
  store.write.mockRejectedValueOnce(new Error('disk'));
  await expect(latest?.replace(Buffer.from('failed'))).rejects.toThrow();
  expect((await source.read(signal))?.bytes).toBe('latest');
  const key = library.editorKey;
  expect(await latest?.replace(Buffer.from(''))).toBe('saved');
  expect(library.editorKey).toBeGreaterThan(key);
  expect((await source.read(signal))?.bytes).toBe('');
  library.remove(id);
  expect(await source.read(signal)).toBeUndefined();
});

function fixture(records: NoteRecord[] = []) {
  const data = new Map(records.map(record => [record.id, record]));
  const remote = new Map<string, NoteEntry>();
  const store = {
    list: async () => [...data.values()],
    read: async (id: string) => data.get(id),
    write: vi.fn(async (rows: NoteRecord[]) => { rows.forEach(row => data.set(row.id, structuredClone(row))); }),
  };
  const directory = {
    list: vi.fn(async () => ({ entries: [...remote.values()] })),
    put: vi.fn(async (id: string, change: NoteChange) => {
      const existing = remote.get(id);
      if (existing && existing.revision !== change.revision) return { conflict: true, entry: existing };
      const result = { ...change, id, modified: 90, revision: change.revision + 1 };
      remote.set(id, result);
      return { conflict: false, entry: result };
    }),
  };
  let source: Parameters<NoteOptions['peers']['bindNoteSource']>[0];
  const close = vi.fn();
  const peers = {
    bindNoteSource: (callback: typeof source) => { source = callback; return () => {}; },
    openReader: vi.fn<NoteOptions['peers']['openReader']>(async file => {
      const result = await source(file.id);
      if (!result) throw new Error('missing');
      return { read: result.read, close };
    }),
  };
  const saved = new Map<string, string>();
  const preferences = notePreferences({
    getItem: key => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value),
    removeItem: key => saved.delete(key),
  });
  const options = { scope: 'alice', store, directory, peers, preferences, newId: randomUUID };
  function start() {
    const library = new NoteLibrary(options);
    disconnect.push(library.connect());
    return library;
  }
  return { options, data, remote, store, directory, peers, close, saved, start, library: start() };
}

it('keeps the mode local and resumes only the selected note in the same library', async () => {
  const { options, library, saved, start, directory } = fixture();
  await library.load();
  expect(options.preferences.mode()).toBe('ir');
  library.create();
  library.edit({ title: 'Private title', markdown: 'Private text' });
  await library.refresh();
  options.preferences.saveMode('sv');
  const resumed = start();
  await resumed.load();
  expect(resumed.active).toBe(library.active);
  expect(resumed.options.preferences.mode()).toBe('sv');
  expect(options.preferences.openNote('bob')).toBeNull();
  expect([...saved.values()].sort()).toEqual([library.active, 'sv'].sort());
  expect(directory.put).toHaveBeenCalledOnce();
  resumed.leave();
  const list = start();
  await list.load();
  expect(list.active).toBeUndefined();
  expect(options.preferences.mode()).toBe('sv');
});

it('never restores removed or unavailable notes or downloads them in the background', async () => {
  const remote = entry(draft());
  const removed = { id: randomUUID(), draft: { ...draft(), deleted: true } };
  const { options, start, peers } = fixture([{ id: remote.id, remote }, removed]);
  for (const id of [remote.id, removed.id, randomUUID()]) {
    options.preferences.saveOpenNote(options.scope, id);
    const resumed = start();
    await resumed.load();
    expect(resumed.active).toBeUndefined();
    expect(options.preferences.openNote(options.scope)).toBeNull();
  }
  expect(peers.openReader).not.toHaveBeenCalled();
});

it('resumes the last selection even when a different note is newer and clears it on deletion', async () => {
  const first = { id: randomUUID(), draft: draft('first') };
  const newer = { id: randomUUID(), draft: { ...draft('newer'), modified: 2 } };
  const { options, library, start } = fixture([first, newer]);
  await library.load();
  await library.open(newer.id);
  await library.open(first.id);
  const resumed = start();
  await resumed.load();
  expect(resumed.entries()[0].id).toBe(newer.id);
  expect(resumed.active).toBe(first.id);
  resumed.remove();
  expect(options.preferences.openNote(options.scope)).toBeNull();
  await vi.waitFor(() => expect(resumed.syncing).toBe(false));
  expect(resumed.entries().map(row => row.id)).toEqual([newer.id]);
});

it('rejects unknown modes and keeps usable preferences if storage is blocked', () => {
  const unavailable = () => { throw new Error('unavailable'); };
  const blocked = notePreferences({ getItem: unavailable, setItem: unavailable, removeItem: unavailable });
  expect(blocked.mode()).toBe('ir');
  blocked.saveMode('wysiwyg');
  expect(blocked.mode()).toBe('wysiwyg');
  blocked.saveSplitRatio(false, 0.67);
  expect(blocked.splitRatio(false)).toBe(0.67);
  expect(blocked.splitRatio(true)).toBe(0.5);
  const unknown = notePreferences({ getItem: () => 'invalid', setItem: vi.fn(), removeItem: vi.fn() });
  expect(unknown.mode()).toBe('ir');
  expect(unknown.shortcuts()).toEqual(defaultShortcuts);
  const custom = { ...defaultShortcuts, toggle: 'Ctrl+Shift+M' };
  blocked.saveShortcuts(custom);
  expect(blocked.shortcuts()).toEqual(custom);
  expect(editorMessage({ type: 'mode', mode: 'unknown' })).toBeUndefined();
  expect(editorMessage({ type: 'mode', mode: 'sv', markdown: 'unrelated' })).toEqual({ type: 'mode', mode: 'sv' });
});

it('accepts web links only and preserves their query and fragment', () => {
  const url = 'https://example.org/path?x=1&x=2#part';
  expect(editorMessage({ type: 'openLink', url, markdown: 'unrelated' })).toEqual({ type: 'openLink', url });
  for (const unsafe of ['file:///secret', 'javascript:void(0)', '//example.org', '#local', 'data:text/plain,x',
    'https://a:b@example.org', 'http://x y', 'http:///redirect', 'https://x/\n', 'https://x/' + 'a'.repeat(4096),
    null, {}]) {
    expect(editorMessage({ type: 'openLink', url: unsafe })).toBeUndefined();
  }
  const text = '文档：' + url + '。';
  expect(editorMessage({ type: 'textLink', text, offset: 6 })).toEqual({ type: 'openLink', url });
  expect(editorMessage({ type: 'textLink', text: text.padEnd(8193), offset: 6 })).toBeUndefined();
  for (const offset of [-1, null, 1, text.length - 1, NaN, 6.5]) {
    expect(editorMessage({ type: 'textLink', text, offset })).toBeUndefined();
  }
});

it('keeps split proportions local, separate by orientation and bounded', () => {
  const { saved, options: { preferences } } = fixture();
  expect(preferences.splitRatio(false)).toBe(0.5);
  preferences.saveSplitRatio(false, 0.6);
  preferences.saveSplitRatio(true, 0.4);
  preferences.saveSplitRatio(true, 1);
  expect(preferences.splitRatio(false)).toBe(0.6);
  expect(preferences.splitRatio(true)).toBe(0.4);
  for (const ratio of [undefined, null, '0.5', NaN, Infinity, 0.09, 0.91]) {
    expect(editorMessage({ type: 'split', ratio })).toBeUndefined();
  }
  for (const value of ['invalid', 'Infinity', '', '-1', '0.99']) {
    saved.set('remoteai:notes:source-height', value);
    expect(preferences.splitRatio(true)).toBe(0.5);
  }
  for (const ratio of [0.1, 0.5, 0.9]) {
    expect(editorMessage({ type: 'split', ratio, markdown: 'unrelated' })).toEqual({ type: 'split', ratio });
  }
});

it('adds table and movement shortcuts to older preferences without losing custom bindings', () => {
  const { saved, options: { preferences } } = fixture();
  const previous = { toggle: 'Ctrl+Shift+M', save: 'Ctrl+S', bold: 'Alt+B', italic: 'Alt+I', strike: 'Ctrl+D' };
  saved.set('remoteai:notes:shortcuts', JSON.stringify(previous));
  expect(preferences.shortcuts()).toEqual({ ...defaultShortcuts, ...previous });
  expect(isNoteShortcuts(previous)).toBe(false);
  expect(isNoteShortcuts({ ...previous, table: 'Alt+I' })).toBe(false);
  const withTable = { ...previous, table: 'Ctrl+Shift+T' };
  saved.set('remoteai:notes:shortcuts', JSON.stringify(withTable));
  expect(preferences.shortcuts()).toEqual({
    ...withTable, moveUp: 'Alt+Shift+ArrowUp', moveDown: 'Alt+Shift+ArrowDown',
  });
  saved.set('remoteai:notes:shortcuts', JSON.stringify({ ...previous, table: 'Ctrl+S' }));
  expect(preferences.shortcuts()).toEqual(defaultShortcuts);
});

it('round-trips customized block shortcuts and rejects conflicts and malformed arrow bindings', () => {
  const { preferences } = fixture().options;
  const shortcuts = { ...defaultShortcuts, moveUp: 'Alt+ArrowUp', moveDown: 'Ctrl+Shift+D' };
  expect(editorMessage({ type: 'shortcuts', shortcuts })).toEqual({ type: 'shortcuts', shortcuts });
  preferences.saveShortcuts(shortcuts);
  expect(preferences.shortcuts()).toEqual(shortcuts);
  for (const moveDown of ['Alt+ArrowUp', 'ArrowDown', 'Shift+ArrowDown', 'Alt+Arrow', 'Ctrl+Z', 'Ctrl+B']) {
    expect(isNoteShortcuts({ ...shortcuts, moveDown })).toBe(false);
  }
});

it('accepts table clipboard requests and dialog state only with valid payloads', () => {
  const copy = { type: 'copyTable', markdown: '| A | B |\n| -- | :---: |\n| 1 | 2 |\n' };
  expect(editorMessage(copy)).toEqual(copy);
  const oneColumn = { ...copy, markdown: 'Title\n|---|\nvalue\n' };
  expect(editorMessage(oneColumn)).toEqual(oneColumn);
  for (const markdown of ['test', '|a|b|', '|x|\nplain-text', 'Heading\n---', '', 1, null]) {
    expect(editorMessage({ ...copy, markdown })).toBeUndefined();
  }
  const state = { type: 'editorDialog', open: true };
  expect(editorMessage(state)).toEqual(state);
  expect(editorMessage({ ...state, open: 1 })).toBeUndefined();
});

it('only accepts complete shortcut configurations with distinct supported bindings', () => {
  const { preferences } = fixture().options;
  const shortcuts = { ...defaultShortcuts, toggle: 'Alt+/', italic: 'Cmd+Shift+I' };
  expect(editorMessage({ type: 'shortcuts', shortcuts })).toEqual({ type: 'shortcuts', shortcuts });
  preferences.saveShortcuts(shortcuts);
  expect(preferences.shortcuts()).toEqual(shortcuts);
  for (const toggle of ['Ctrl+Alt+9', 'Ctrl+C', 'Ctrl+B', 'Ctrl+Z', 'Ctrl+Shift+V', 'Ctrl', '/', 'Shift+B', null]) {
    expect(editorMessage({ type: 'shortcuts', shortcuts: { ...shortcuts, toggle } })).toBeUndefined();
  }
  expect(isNoteShortcuts({ toggle: 'Ctrl+/' })).toBe(false);
  expect(isNoteShortcuts({ ...shortcuts, extra: 'Ctrl+Shift+P' })).toBe(false);
  expect(isNoteShortcuts({ ...shortcuts, save: 'Alt+/' })).toBe(false);
});

it('imports independent files without an empty revision and exports a different draft without navigating', async () => {
  const { library, start, directory } = fixture();
  await library.load();
  const documents = [{ title: 'Plan', markdown: '# Morning\r\n' }, { title: 'Plan', markdown: 'Afternoon' }];
  library.create(documents);
  const [first, second] = library.entries();
  expect(library.active).toBe(first.id);
  expect(second.id).not.toBe(first.id);
  const key = library.editorKey;
  const signal = new AbortController().signal;
  expect(await library.copyForExport(second.id, signal)).toMatchObject(documents[1]);
  expect(library.active).toBe(first.id);
  expect(library.editorKey).toBe(key);
  await library.refresh();
  expect(directory.put).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(directory.put.mock.calls)).not.toMatch(/Morning|Afternoon/);
  const resumed = start();
  await resumed.load();
  expect(resumed.active).toBe(first.id);
  expect(await resumed.copyForExport(first.id, signal)).toMatchObject(documents[0]);
  resumed.remove();
  expect(await resumed.copyForExport(first.id, signal)).toBeUndefined();
  await vi.waitFor(() => expect(resumed.syncing).toBe(false));
});

it('renames and removes only the requested id when two notes have the same title', async () => {
  const { library, remote, directory, options, start } = fixture();
  await library.load();
  library.create([{ title: 'Plan', markdown: 'Keep' }, { title: 'Plan', markdown: '# Other\n' }]);
  await library.refresh();
  const active = library.active!;
  const target = library.entries().find(row => row.id !== active)!;
  const key = library.editorKey;
  const before = target.copy!;
  library.edit({ markdown: 'In progress' });
  expect(await library.renameEntry(target.id, '  Trip  ')).toBe(true);
  expect(library.record(target.id)?.draft).toMatchObject({ title: 'Trip', markdown: '# Other\n', salt: before.salt });
  expect(library.selected?.draft?.markdown).toBe('In progress');
  await library.refresh();
  expect(remote.get(target.id)).toMatchObject({ title: 'Trip', versionKey: target.remote!.versionKey });
  expect(remote.get(active)?.title).toBe('Plan');
  expect(JSON.stringify(directory.put.mock.calls)).not.toMatch(/In progress|Other/);
  library.remove(target.id);
  expect(library.active).toBe(active);
  expect(library.editorKey).toBe(key);
  expect(options.preferences.openNote(options.scope)).toBe(active);
  await vi.waitFor(() => expect(library.syncing).toBe(false));
  expect(remote.get(target.id)?.deleted).toBe(true);
  const resumed = start();
  await resumed.load();
  expect(resumed.entries().map(row => row.id)).toEqual([active]);
  expect(resumed.selected?.copy?.markdown).toBe('In progress');
});

it('does not write invalid, unchanged, missing or deleted rename targets', async () => {
  const row = entry(draft());
  const { library, store, directory } = fixture([{ id: row.id, remote: row }]);
  await library.load();
  for (const name of ['  ', '\n\t', ' Plan ']) expect(await library.renameEntry(row.id, name)).toBe(false);
  expect(await library.renameEntry(randomUUID(), 'New')).toBe(false);
  expect(directory.put).not.toHaveBeenCalled();
  expect(store.write).not.toHaveBeenCalled();
  library.remove(row.id);
  expect(await library.renameEntry(row.id, 'Undelete')).toBe(false);
  await vi.waitFor(() => expect(library.syncing).toBe(false));
  expect(directory.put).toHaveBeenCalledOnce();
});

it('renames a newer remote body without downloading it or publishing the stale local copy', async () => {
  const copy = { ...draft('Previous'), revision: 1 };
  const latest = entry(draft('Remote'), 2);
  const { library, remote, directory, peers } = fixture([{ id: latest.id, copy, remote: latest }]);
  await library.load();
  expect(await library.renameEntry(latest.id, 'New')).toBe(true);
  expect(directory.put).toHaveBeenCalledWith(latest.id, {
    revision: 2, title: 'New', versionKey: latest.versionKey, deleted: false,
  });
  expect(library.record(latest.id)?.copy).toEqual(copy);
  expect(remote.get(latest.id)).toMatchObject({ title: 'New', revision: 3 });
  library.remove(latest.id);
  expect(library.notice).toBe('changed');
  expect(library.entries()).toHaveLength(1);
  expect(peers.openReader).not.toHaveBeenCalled();
});

it('adopts a concurrent rename without replacing it or creating an empty local document', async () => {
  const initial = entry(draft());
  const { library, remote, peers } = fixture([{ id: initial.id, remote: initial }]);
  await library.load();
  const latest = { ...initial, revision: 2, title: 'Elsewhere' };
  remote.set(initial.id, latest);
  expect(await library.renameEntry(initial.id, 'New')).toBe(false);
  expect(library.entries()).toEqual([{ id: initial.id, remote: latest }]);
  expect(peers.openReader).not.toHaveBeenCalled();
});

it('publishes only metadata after writing the replica and never infers a title from Markdown', async () => {
  const { library, directory, data, remote } = fixture();
  await library.refresh();
  library.create();
  library.edit({ markdown: 'private heading' });
  const id = library.active!;
  const put = directory.put.getMockImplementation()!;
  directory.put.mockImplementationOnce(async (key, change) => {
    expect(data.get(id)?.outgoing?.copy.markdown).toBe('private heading');
    return put(key, change);
  });
  await library.refresh();
  const change = directory.put.mock.calls[0][1];
  expect(Object.keys(change).sort()).toEqual(['deleted', 'revision', 'title', 'versionKey']);
  expect(change.title).not.toContain('private');
  expect(change.versionKey).toMatch(/^[a-f0-9]{64}$/);
  expect(remote.get(id)?.revision).toBe(1);
  expect(library.entries('private heading')).toHaveLength(1);
  expect(library.entries('unrelated')).toHaveLength(0);
  expect(library.selected?.copy?.revision).toBe(1);
});

it('a full disk never advertises an unavailable version and a retry persists the in-memory draft', async () => {
  const { library, directory, store } = fixture();
  await library.load();
  const write = store.write.getMockImplementation()!;
  store.write.mockRejectedValue(new Error('full'));
  library.create();
  library.edit({ markdown: 'not yet saved' });
  await library.refresh();
  expect(library.storageError).toBe(true);
  expect(directory.put).not.toHaveBeenCalled();
  store.write.mockImplementation(write);
  await library.refresh();
  expect(library.storageError).toBe(false);
  expect(library.selected?.copy?.markdown).toBe('not yet saved');
});

it('recovers after losing a PUT acknowledgement without making a duplicate or dropping the next edit', async () => {
  const { library, directory, remote, start } = fixture();
  await library.load();
  library.create();
  library.edit({ markdown: 'first' });
  const id = library.active!;
  const put = directory.put.getMockImplementation()!;
  directory.put.mockImplementationOnce(async (key, change) => {
    await put(key, change);
    throw new Error('lost response');
  });
  await library.refresh();
  expect(library.offline).toBe(true);
  expect(remote.get(id)?.revision).toBe(1);
  const resumed = start();
  await resumed.load();
  await resumed.open(id);
  resumed.edit({ markdown: 'second' });
  await resumed.refresh();
  expect(remote.size).toBe(1);
  expect(remote.get(id)?.revision).toBe(2);
  expect(resumed.selected?.copy?.markdown).toBe('second');
  expect(resumed.selected?.outgoing).toBeUndefined();
});

it('retains edits made while a write is in flight and skips whitespace-only title changes', async () => {
  const { library, directory } = fixture();
  await library.load();
  library.create();
  library.edit({ markdown: 'first', title: 'Plan' });
  const put = directory.put.getMockImplementation()!;
  directory.put.mockImplementationOnce(async (key, change) => {
    library.edit({ markdown: 'next' });
    return put(key, change);
  });
  await library.refresh();
  expect(library.selected?.copy?.markdown).toBe('first');
  expect(library.selected?.draft).toMatchObject({ markdown: 'next', revision: 1 });
  await library.refresh();
  library.edit({ title: '  Plan ' });
  await library.refresh();
  expect(library.offline).toBe(false);
  expect(library.selected?.copy).toMatchObject({ title: 'Plan', revision: 2, markdown: 'next' });
  expect(directory.put).toHaveBeenCalledTimes(2);
});

it('never lets a stale directory replace an offline copy, even if its clock is ahead', () => {
  const copy = { ...draft(), revision: 3 };
  const remote = entry(copy, 3);
  const row = { id: remote.id, remote, copy };
  expect(reconcile(row, { ...remote, revision: 2, modified: 999 }, randomUUID).rows).toEqual([]);
  const rename = { ...remote, revision: 4, title: 'New' };
  expect(reconcile(row, rename, randomUUID).rows[0].copy).toMatchObject({ title: 'New', revision: 4 });
  expect(reconcile(row, { ...rename, versionKey: 'b'.repeat(64) }, randomUUID).rows[0].copy).toEqual(copy);
});

it('a new remote version blocks a pending delete and keeps the previous readable replica', async () => {
  const copy = { ...draft(), revision: 1 };
  const remote = entry(copy);
  const { library, remote: server } = fixture([{ id: remote.id, copy, remote }]);
  await library.load();
  await library.open(remote.id);
  server.set(remote.id, entry(draft('elsewhere'), 2, remote.id));
  library.remove();
  await vi.waitFor(() => expect(library.syncing).toBe(false));
  expect(library.notice).toBe('changed');
  expect(library.entries()[0].copy).toEqual(copy);
  expect(server.get(remote.id)?.revision).toBe(2);
});

it('a remote tombstone retires the original while a conflicting local draft survives separately', async () => {
  const copy = { ...draft(), revision: 1 };
  const remote = entry(copy);
  const { library, remote: server, start } = fixture([{ id: remote.id, copy, remote }]);
  await library.load();
  await library.open(remote.id);
  library.edit({ markdown: 'recovered' });
  server.set(remote.id, { ...remote, title: '', deleted: true, versionKey: '', revision: 2 });
  await library.refresh();
  expect(library.entries()).toHaveLength(1);
  expect(library.active).not.toBe(remote.id);
  expect(currentCopy(library.selected!)?.markdown).toBe('recovered');
  expect(server.get(remote.id)?.deleted).toBe(true);
  const resumed = start();
  await resumed.load();
  expect(resumed.active).toBe(library.active);
});

it('a stale offline edit forks immediately and a late download cannot replace it', async () => {
  const copy = { ...draft(), revision: 1 };
  const remote = entry(draft('other'), 2);
  const { library, peers } = fixture([{ id: remote.id, copy, remote }]);
  await library.load();
  let release!: () => void;
  peers.openReader.mockImplementationOnce(async () => {
    await new Promise<void>(resolve => { release = resolve; });
    throw new Error('late');
  });
  const opening = library.open(remote.id);
  library.edit({ markdown: 'saved' });
  release();
  await opening;
  expect(library.notice).toBe('conflict');
  expect(library.selected?.draft?.markdown).toBe('saved');
  expect(library.entries()).toHaveLength(2);
});

it('only serves the exact published version with a fresh salt, including Unicode over multiple chunks', async () => {
  const copy = draft('散步🚶'.repeat(25000));
  const remote = entry(copy);
  const { options, close, peers } = fixture([{ id: remote.id, copy, remote }]);
  expect(publishedFields(draft(copy.markdown)).versionKey).not.toEqual(remote.versionKey);
  const signal = new AbortController().signal;
  const fetched = await receiveNote(remote, options, signal);
  expect(fetched.markdown).toBe(copy.markdown);
  expect(fetched.revision).toBe(1);
  expect(close).toHaveBeenCalledOnce();
  const file = peers.openReader.mock.calls[0][0];
  expect(file.id).toBe(versionId(remote.id, remote.versionKey));
  await expect(receiveNote({ ...remote, versionKey: 'a'.repeat(64) }, options, signal)).rejects.toThrow();
  const other = fixture();
  bindNotes(other.options);
  await expect(receiveNote(remote, other.options, signal)).rejects.toThrow();
});

it.each(['AAAAAA==', 'f////w==', 'AAAAJA=='])('rejects truncated, oversized and corrupt data (%s)', async header => {
  const { options, close, peers } = fixture();
  peers.openReader.mockResolvedValue({ read: async start => start ? 'A'.repeat(48) : header, close });
  await expect(receiveNote(entry(draft()), options, new AbortController().signal)).rejects.toThrow('client.notes.invalid');
  expect(close).toHaveBeenCalledOnce();
});

it('rejects malformed or duplicate directory entries and counts the UTF-8 limit in bytes', () => {
  const row = entry(draft());
  expect(() => parseDirectory({ entries: [row, row] })).toThrow();
  expect(() => parseDirectory({ entries: [{ ...row, modified: Infinity }] })).toThrow();
  expect(() => parseDirectory({ entries: [{ ...row, versionKey: '' }] })).toThrow();
  expect(fitsTransfer(draft('a'.repeat(maxNoteBytes)))).toBe(true);
  expect(fitsTransfer(draft('界'.repeat(Math.ceil(maxNoteBytes / 3))))).toBe(false);
});

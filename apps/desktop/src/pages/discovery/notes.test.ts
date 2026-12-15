import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { NoteLibrary } from '../../../../../shared/notes/library';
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
  const options = { scope: 'alice', store, directory, peers, newId: randomUUID };
  function start() {
    const library = new NoteLibrary(options);
    disconnect.push(library.connect());
    return library;
  }
  return { options, data, remote, store, directory, peers, close, start, library: start() };
}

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
  const { library, remote: server } = fixture([{ id: remote.id, copy, remote }]);
  await library.load();
  await library.open(remote.id);
  library.edit({ markdown: 'recovered' });
  server.set(remote.id, { ...remote, title: '', deleted: true, versionKey: '', revision: 2 });
  await library.refresh();
  expect(library.entries()).toHaveLength(1);
  expect(library.active).not.toBe(remote.id);
  expect(currentCopy(library.selected!)?.markdown).toBe('recovered');
  expect(server.get(remote.id)?.deleted).toBe(true);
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

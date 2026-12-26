import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { boardDocument, boardMessage, boardSettings } from '../../../../../shared/boards/document';
import { boardFormat, BoardLibrary, boardsPath, type BoardOptions,
  type BoardRecord } from '../../../../../shared/boards/library';
import { emptyScene, isBoardScene } from '../../../../../shared/boards/scene';
import { folderPreferences } from '../../../../../shared/library/preferences';
import { currentCopy, maxReplicaBytes, type ReplicaChange, type ReplicaEntry,
  type ReplicaSource } from '../../../../../shared/replicas/model';
import { directoryChange, fitsTransfer } from '../../../../../shared/replicas/transfer';

const stop: (() => void)[] = [];
afterEach(() => stop.splice(0).forEach(close => close()));
const shape = { type: 'text', text: 'private', id: 'a', x: -3, y: .5, width: 20, height: 10 };
const scene = (elements: unknown[], files: unknown = {}) =>
  JSON.stringify({ ...JSON.parse(emptyScene), elements, files });
const first = scene([shape]);
const next = scene([{ ...shape, text: 'edited' }]);
const fromDisk = (rows: Map<string, BoardRecord>, id: string) => currentCopy(rows.get(id)!);

function account() {
  const entries = new Map<string, ReplicaEntry>();
  const directory = {
    list: vi.fn(async () => ({ entries: [...entries.values()] })),
    put: vi.fn(async (id: string, change: ReplicaChange) => {
      const stored = entries.get(id);
      if (stored && stored.revision !== change.revision) return { conflict: true, entry: stored };
      const entry = { ...change, id, revision: change.revision + 1, modified: Date.now() };
      entries.set(id, entry);
      return { entry, conflict: false };
    }),
  };
  const sources = new Set<ReplicaSource>();
  function device(disk = new Map<string, BoardRecord>(), signedIn = true, preferences?: BoardOptions['preferences']) {
    const store = {
      list: async () => [...disk.values()].map(row => structuredClone(row)),
      read: async (id: string) => disk.get(id),
      write: vi.fn(async (rows: BoardRecord[]) => { for (const row of rows) disk.set(row.id, structuredClone(row)); }),
    };
    const close = vi.fn();
    const peers = {
      bindBoardSource: (source: ReplicaSource) => {
        sources.add(source);
        return () => { sources.delete(source); };
      },
      openReader: vi.fn<BoardOptions['peers']['openReader']>(async file => {
        for (const source of sources) {
          const data = await source(file.id);
          if (data) return { read: data.read, close };
        }
        throw new Error('missing peer');
      }),
    };
    const library = new BoardLibrary({ scope: signedIn ? 'alice' : 'local', store, peers, newId: randomUUID,
      preferences, directory: signedIn ? directory : undefined });
    const detach = library.connect();
    stop.push(detach);
    return { library, disk, store, peers, close, detach };
  }
  async function published() {
    const author = device();
    const { library } = author;
    await library.refresh();
    library.create();
    library.rename('Plan');
    library.changeScene(first);
    await library.refresh();
    return { ...author, id: library.active! };
  }
  return { device, directory, entries, published, sources };
}

it('validates the full Excalidraw scene and refreshes the editor after a confirmed write', async () => {
  const { library, id, disk } = await account().published();
  const source = library.documentSource(id);
  const signal = new AbortController().signal;
  const copy = await source.read(signal);
  expect(copy?.bytes).toBe(first);
  expect(await copy?.replace(Buffer.from('{"type":"excalidraw"}'))).toBe('invalid');
  expect(fromDisk(disk, id)?.scene).toBe(first);
  const key = library.editorKey;
  expect(await copy?.replace(Buffer.from(next))).toBe('saved');
  expect(fromDisk(disk, id)?.scene).toBe(next);
  expect(library.editorKey).toBeGreaterThan(key);
  expect(await copy?.replace(Buffer.from(first))).toBe('changed');
  expect((await source.read(signal))?.bytes).toBe(next);
});

it('rechecks nested board placements before deleting a folder from an older window', async () => {
  const { device } = account();
  const preferences = folderPreferences('boards');
  const { library, disk } = device(undefined, false, preferences);
  await library.load();
  const parent = library.folders.create('Planning')!;
  const child = library.folders.create('Sketches', parent)!;
  library.createIn(child, [{ title: 'Layout', scene: first }]);
  const id = library.active!;
  await library.refresh();
  const stale = library.folderRemoval(parent)!;
  const other = device(disk, false, preferences).library;
  await other.load();
  expect(other.move({ kind: 'file', id }, '')).toBe(true);
  stale.remove();
  expect(library.notice).toBe('folderChanged');
  expect(library.folders.index.folders.has(child)).toBe(true);
  expect(library.active).toBe(id);
  expect(library.folders.index.parents.has(id)).toBe(false);
  library.folderRemoval(parent)!.remove();
  await library.refresh();
  expect(library.folders.index.folders.size).toBe(0);
  expect(fromDisk(disk, id)?.scene).toBe(first);
});

it('keeps a folder when a new board placement arrives before the local listing', async () => {
  const { device } = account();
  const preferences = folderPreferences('boards');
  const { library, disk } = device(undefined, false, preferences);
  await library.load();
  const parent = library.folders.create('Shared')!;
  const stale = library.folderRemoval(parent)!;
  const other = device(disk, false, preferences).library;
  await other.load();
  other.createIn(parent, [{ title: 'Layout', scene: first }]);
  await other.refresh();
  stale.remove();
  expect(library.notice).toBe('folderChanged');
  expect(library.folders.index.parents.get(other.active!)).toBe(parent);
});

it('preserves the board in an open removal dialog after its drawing changes', async () => {
  const { library, id } = await account().published();
  const parent = library.folders.create('Planning')!;
  library.move({ kind: 'file', id }, parent);
  const stale = library.folderRemoval(parent)!;
  library.changeScene(next);
  stale.remove();
  expect(library.notice).toBe('folderChanged');
  expect(library.contents(parent)?.files.get(id)?.draft?.scene).toBe(next);
});

it('keeps Excalidraw scenes and private salts out of the directory and only requests bytes on open', async () => {
  const { device, directory, entries, published, sources } = account();
  const { id, disk, detach } = await published();
  expect(boardsPath).toBe('/api/v1/boards');
  const change = directory.put.mock.calls[0][1];
  expect(Object.keys(change).sort()).toEqual(['deleted', 'revision', 'title', 'versionKey']);
  expect(change).toMatchObject({ revision: 0, title: 'Plan', deleted: false });
  expect(JSON.stringify(change)).not.toMatch(/private|salt|excalidraw|element|data:/);
  expect(change.versionKey).toMatch(/^[a-f0-9]{64}$/);
  expect(entries.get(id)!.revision).toBe(1);
  const other = device();
  await other.library.refresh();
  expect(other.disk.get(id)).toEqual({ id, remote: entries.get(id) });
  expect(other.peers.openReader).not.toHaveBeenCalled();
  const [source] = sources;
  expect(await source('note-' + id + '-' + change.versionKey)).toBeUndefined();
  expect(await source(boardFormat.versionId(randomUUID(), change.versionKey))).toBeUndefined();
  await other.library.open(id);
  expect(other.peers.openReader).toHaveBeenCalledWith(expect.objectContaining({
    id: 'board-' + id + '-' + change.versionKey,
  }), expect.any(AbortSignal));
  expect(other.close).toHaveBeenCalledOnce();
  expect(fromDisk(other.disk, id)).toEqual(fromDisk(disk, id));
  detach();
  const restarted = device(other.disk);
  directory.list.mockRejectedValueOnce(new Error('offline'));
  await restarted.library.refresh();
  await restarted.library.open(id);
  expect(restarted.library.offline).toBe(true);
  expect(restarted.library.selected?.copy?.scene).toBe(first);
  expect(restarted.peers.openReader).not.toHaveBeenCalled();
});

it('reuses a verified copy on title changes, and fetches a newer scene only on demand', async () => {
  const { device, entries, published } = account();
  const author = await published();
  const { id } = author;
  const { library, peers } = device();
  await library.refresh();
  await library.open(id);
  const key = entries.get(id)!.versionKey;
  author.library.rename('Sketch');
  await author.library.refresh();
  expect(entries.get(id)).toMatchObject({ versionKey: key, revision: 2 });
  await library.refresh();
  expect(library.selected?.copy).toMatchObject({ title: 'Sketch', scene: first, revision: 2 });
  author.library.changeScene(next);
  await author.library.refresh();
  await library.refresh();
  expect(peers.openReader).toHaveBeenCalledOnce();
  expect(library.selected?.copy?.scene).toBe(first);
  await library.latest();
  expect(peers.openReader).toHaveBeenCalledTimes(2);
  expect(library.selected?.copy).toMatchObject({ scene: next, revision: 3 });
});

it('rejects truncated data, wrong digests and invalid scenes without replacing the cached copy', async () => {
  const { device, entries, published } = account();
  const author = await published();
  const { id } = author;
  const { library, peers, disk } = device();
  await library.refresh();
  await library.open(id);
  author.library.changeScene(next);
  await author.library.refresh();
  await library.refresh();
  const close = vi.fn();
  for (const payload of ['AA==', '/////w==', 'AAAAJA==']) {
    peers.openReader.mockResolvedValueOnce({ read: async () => payload, close });
    await library.latest();
    expect(library.notice).toBe('missing');
    expect(fromDisk(disk, id)?.scene).toBe(first);
  }
  expect(close).toHaveBeenCalledTimes(3);
  const stored = author.disk.get(id)!;
  const changed = Buffer.from(stored.copy!.salt + next.replace('edited', 'forged'));
  const header = Buffer.alloc(4);
  header.writeUInt32BE(changed.length);
  peers.openReader.mockResolvedValueOnce({
    read: async offset => (offset ? changed : header).toString('base64'), close,
  });
  await library.latest();
  expect(close).toHaveBeenCalledTimes(4);
  expect(library.notice).toBe('missing');
  expect(fromDisk(disk, id)?.scene).toBe(first);
  stored.copy!.scene = first;
  await library.latest();
  expect(library.notice).toBe('missing');
  stored.copy!.scene = '{"type":"excalidraw","version":9}';
  const versionKey = directoryChange(stored.copy!, boardFormat).versionKey;
  entries.set(id, { ...entries.get(id)!, revision: 3, versionKey });
  await library.refresh();
  await library.latest();
  expect(library.notice).toBe('missing');
  expect(fromDisk(disk, id)?.scene).toBe(first);
});

it('aborts a pending read when leaving or disconnecting and never creates a blank local replacement', async () => {
  const { device, published } = account();
  const { id } = await published();
  for (const exit of ['leave', 'detach'] as const) {
    const { library, peers, detach, disk } = device();
    await library.refresh();
    peers.openReader.mockImplementationOnce((_, signal) => new Promise((_, reject) => {
      signal!.addEventListener('abort', () => reject(new Error('cancelled')));
    }));
    const pending = library.open(id);
    expect(library.fetching).toBe(true);
    if (exit === 'leave') library.leave();
    else detach();
    await pending;
    expect(library.fetching).toBe(false);
    expect(library.notice).toBeUndefined();
    expect(fromDisk(disk, id)).toBeUndefined();
  }
});

it.each(['rename', 'redraw'] as const)('follows one %s during a download without accepting stale bytes', async edit => {
  const { device, published, sources } = account();
  const author = await published();
  const { library, peers, disk } = device();
  await library.refresh();
  const [source] = sources;
  peers.openReader.mockImplementationOnce(async file => {
    const bytes = (await source(file.id))!;
    if (edit === 'rename') author.library.rename('New plan');
    else author.library.changeScene(next);
    await author.library.refresh();
    await library.refresh();
    return { read: bytes.read, close: vi.fn() };
  });
  const opening = library.open(author.id);
  await library.latest();
  expect(library.notice).toBeUndefined();
  await opening;
  expect(peers.openReader).toHaveBeenCalledTimes(edit === 'rename' ? 1 : 2);
  expect(fromDisk(disk, author.id)).toEqual(fromDisk(author.disk, author.id));
  expect(fromDisk(disk, author.id)?.revision).toBe(2);
});

it('coalesces overlapping refreshes and waits for a local write before publishing a version', async () => {
  const { device, directory } = account();
  const { library, disk, store } = device();
  await library.load();
  let resume!: () => void;
  const wait = new Promise<void>(resolve => { resume = resolve; });
  directory.list.mockImplementationOnce(async () => { await wait; return { entries: [] }; });
  const firstRun = library.refresh();
  await vi.waitFor(() => expect(directory.list).toHaveBeenCalledOnce());
  expect(library.refresh()).toBe(firstRun);
  expect(library.refresh()).toBe(firstRun);
  expect(directory.list).toHaveBeenCalledOnce();
  resume();
  await vi.waitFor(() => expect(library.syncing).toBe(false));
  expect(directory.list).toHaveBeenCalledTimes(2);
  store.write.mockRejectedValueOnce(new Error('disk full')).mockRejectedValueOnce(new Error('disk full'));
  library.create();
  await library.refresh();
  expect(library.storageError).toBe(true);
  expect(directory.put).not.toHaveBeenCalled();
  await library.refresh();
  expect(library.storageError).toBe(false);
  expect(fromDisk(disk, library.active!)?.revision).toBe(1);
  expect(directory.put).toHaveBeenCalledOnce();
});

it('preserves a draft across failure, restart and concurrent deletion', async () => {
  const { device, directory, entries, published } = account();
  const author = await published();
  const { library, disk } = device();
  await library.refresh();
  await library.open(author.id);
  library.changeScene(next);
  directory.put.mockRejectedValueOnce(new Error('timeout'));
  await library.refresh();
  expect(library.offline).toBe(true);
  expect(fromDisk(disk, author.id)?.scene).toBe(next);
  author.library.remove();
  await vi.waitFor(() => expect(author.library.syncing).toBe(false));
  const resumed = device(disk).library;
  await resumed.refresh();
  expect(resumed.notice).toBe('conflict');
  expect(entries.get(author.id)?.deleted).toBe(true);
  expect(resumed.entries()).toHaveLength(1);
  expect(resumed.entries()[0].id).not.toBe(author.id);
  expect(currentCopy(resumed.entries()[0])?.scene).toBe(next);
  expect(fromDisk(disk, author.id)).toBeUndefined();
});

it('serves a version after a lost acknowledgement without publishing a newer private draft', async () => {
  const { device, directory, entries, published } = account();
  const author = await published();
  const put = directory.put.getMockImplementation()!;
  directory.put.mockImplementationOnce(async (id, change) => {
    await put(id, change);
    throw new Error('response lost');
  });
  author.library.changeScene(next);
  await author.library.refresh();
  expect(author.library.offline).toBe(true);
  expect(entries.get(author.id)?.revision).toBe(2);
  expect(author.disk.get(author.id)?.outgoing?.copy.scene).toBe(next);

  const later = scene([{ ...shape, text: 'pending' }]);
  author.library.changeScene(later);
  await vi.waitFor(() => expect(author.disk.get(author.id)?.draft?.scene).toBe(later));
  const reader = device().library;
  await reader.refresh();
  await reader.open(author.id);
  expect(reader.selected?.copy).toMatchObject({ revision: 2, scene: next });
  author.detach();

  const resumed = device(author.disk).library;
  await resumed.refresh();
  expect(resumed.entries()).toHaveLength(1);
  expect(fromDisk(author.disk, author.id)).toMatchObject({ revision: 3, scene: later });
  await reader.refresh();
  expect(reader.selected?.copy?.scene).toBe(next);
  await reader.latest();
  expect(reader.selected?.copy).toMatchObject({ revision: 3, scene: later });
  expect(directory.put.mock.calls.map(([, change]) => change.revision)).toEqual([0, 1, 2]);
  expect(JSON.stringify(directory.put.mock.calls)).not.toMatch(/private|pending|edited|excalidraw/);
});

it('measures the transfer limit in UTF-8 bytes including multi-byte text and scene metadata', () => {
  const blank = scene([{ ...shape, text: '' }]);
  const space = maxReplicaBytes - Buffer.byteLength(blank);
  const label = '画'.repeat(Math.floor(space / 3)) + 'x'.repeat(space % 3);
  const body = (text: string) => ({
    scene: scene([{ ...shape, text }]), salt: randomUUID(), title: 'Plan', modified: 1, revision: 0, deleted: false,
  });
  const full = body(label);
  expect(Buffer.byteLength(full.scene)).toBe(maxReplicaBytes);
  expect(fitsTransfer(full, boardFormat)).toBe(true);
  expect(fitsTransfer(body(label + 'x'), boardFormat)).toBe(false);
});

it('keeps signed-out or oversized boards local and refuses malformed editor writes', async () => {
  const { directory, device } = account();
  const local = device(undefined, false);
  await local.library.refresh();
  local.library.create();
  local.library.changeScene(first);
  local.library.changeScene('{}');
  await local.library.refresh();
  expect(local.library.notice).toBe('invalid');
  expect(fromDisk(local.disk, local.library.active!)?.scene).toBe(first);
  const { library } = device();
  await library.refresh();
  library.create();
  library.changeScene(scene([{ ...shape, text: 'b'.repeat(maxReplicaBytes) }]));
  await library.refresh();
  expect(library.selected?.draft!.scene.length).toBeGreaterThan(maxReplicaBytes);
  expect(directory.put).not.toHaveBeenCalled();
  library.changeScene(emptyScene);
  await library.refresh();
  expect(directory.put).toHaveBeenCalledOnce();
});

it('accepts only self-contained shapes and image references, and isolates the document bridge', () => {
  const image = { ...shape, type: 'image', fileId: 'pic' };
  const pic = { id: 'pic', dataURL: 'data:image/png;base64,AAAA' };
  expect(isBoardScene(scene([image], { pic }))).toBe(true);
  expect(isBoardScene(scene([{ ...shape, type: 'freedraw', points: [[0, 1]] }]))).toBe(true);
  for (const invalid of [scene([image]), scene([image], { pic: { ...pic, dataURL: 'https://other.test' } }),
    scene([shape, shape]), scene([{ ...shape, x: null }]), scene([{ ...shape, type: 'script' }]),
    scene([{ ...shape, type: 'line', points: [1] }]), '{}', 'null', '']) expect(isBoardScene(invalid)).toBe(false);
  expect(boardMessage({ type: 'input', scene: 5 })).toBeUndefined();
  expect(boardMessage({ type: 'upload', scene: first })).toBeUndefined();
  expect(boardMessage({ type: 'input', scene: first })).toEqual({ type: 'input', scene: first });
  const html = boardDocument({ nonce: 'test', url: '/editor.js?x=1&y="2"', scrollbar: '' });
  expect(html).toContain('src="/editor.js?x=1&amp;y=&quot;2&quot;"');
  expect(html).toContain("script-src 'nonce-test'");
  expect(boardDocument()).toContain("script-src 'none'");
  expect(boardDocument()).not.toContain('<script');
  expect(html.match(/<\/script>/g)).toHaveLength(1);
  expect(html).toContain("default-src 'none'");
  expect(html).not.toContain('https://');
  expect(['zh', 'en', 'ru', 'ja'].map(lang =>
    boardSettings(lang as 'zh' | 'en' | 'ru' | 'ja', false, '', '').locale)).toEqual(['zh-CN', 'en', 'ru-RU', 'ja-JP']);
});

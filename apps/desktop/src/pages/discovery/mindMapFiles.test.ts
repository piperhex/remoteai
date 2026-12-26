import { expect, it, vi } from 'vitest';
import { sha256 } from '@noble/hashes/sha256';
import { fromByteArray } from 'base64-js';
import { LoungeAttachmentManager } from '../../../../../shared/lounge/attachmentManager';
import { workbookKey } from '../../../../../shared/mind-map/controller';
import { mapDocumentSource } from '../../../../../shared/mind-map/documentSource';
import { MapLibrary } from '../../../../../shared/mind-map/library';
import { librarySession } from '../../../../../shared/mind-map/librarySession';
import { MapFileSession } from '../../../../../shared/mind-map/fileSession';
import { checkMapFile, exportRmind, importRmind, mapReferenceFile, maxRmindBytes,
  storeOriginals } from '../../../../../shared/mind-map/rmind';
import { digest } from '../../../../../shared/mind-map/transfer';
import { editorLabels, mapFiles, MiB, type MapAssets } from '../../../../../shared/mind-map/model';
import { encodeBook } from '../../../../../shared/mind-map/workbook';
import type { ExportFile } from '../../../../../shared/mind-map/editorFiles';
import { displayText, translateMessage } from '../../../../../shared/localization/messages';

const bytes = new Uint8Array([0, 1, 2, 254, 255]);
const signal = new AbortController().signal;
const hash = digest(bytes);
const attachment = { hash, name: '报告.pdf', mime: 'application/pdf', size: bytes.length };
const slides = { sheets: [
  { name: '路线图', layout: 'left', canvas: { palette: 'jade', grid: true, spacing: 1.2 },
    root: { id: 'plan', topic: '第一阶段 📍', children: [
      { id: 'a', topic: '需求', direction: 1, expanded: false, files: [attachment] },
      { id: 'b', topic: '发布', direction: 0, files: [{ ...attachment, name: '副本.pdf' }] },
    ] },
    marks: [{ id: 'a', note: 'Keep this', progress: 67, equation: 'x^2', target: 'budget',
      style: { width: 185, text: '#225577', weight: 600 } }, { id: 'b', predecessor: 'a' }],
    arrows: [{ id: 'arrow', from: 'a', to: 'b', label: 'Next', delta1: { x: -8, y: 10 } }],
    groups: [{ id: 'range', kind: 'summary', members: ['a', 'b'], label: '总结' }] },
  { name: '预算', layout: 'right', root: { id: 'budget', topic: '予算 🧮' },
    marks: [{ id: 'budget', target: 'a', labels: ['财务'] }] },
] };

function setup() {
  const data = new Map<string, string>(), originals = new Map<string, Uint8Array>();
  const write = vi.fn((key: string, value: string) => { data.set(key, value); });
  const assets: MapAssets = {
    has: async key => originals.has(key), read: async key => originals.get(key),
    write: vi.fn(async (key, value) => { originals.set(key, value); }),
  };
  const library = new MapLibrary({ assets, device: 'private-device', scope: 'private-scope',
    peers: new LoungeAttachmentManager({ randomId: () => 'test' }), root: 'Idea', newId: () => crypto.randomUUID(),
    write, read: key => data.get(key) ?? null, keys: () => [...data.keys()], remove: key => { data.delete(key); } });
  const send = vi.fn(), download = vi.fn(async (_file: ExportFile) => {});
  const session = (pick: () => Promise<ExportFile | undefined>) => new MapFileSession({
    library, controller: library.current(), send, download, pick, text: displayText,
  });
  return { library, data, originals, assets, write, download, send, session };
}

it('updates the original map across all sheets without reselecting it or losing linked files', async () => {
  const { library, assets } = setup();
  library.create('Roadmap');
  const map = library.current()!;
  map.editBook(slides, 'budget');
  const source = mapDocumentSource(library, map.file.id!);
  const finish = vi.fn(async () => {});
  const detach = library.bindEditor(map, finish);
  const copy = await source.read(signal);
  expect(finish).toHaveBeenCalledOnce();
  detach();
  const book = JSON.parse(String(copy?.bytes));
  expect(await copy?.replace(Buffer.from('{"sheets":[]}'))).toBe('invalid');
  const unlinked = structuredClone(book);
  delete unlinked.sheets[0].root.children[0].files;
  expect(await copy?.replace(Buffer.from(JSON.stringify(unlinked)))).toBe('invalid');
  const forged = structuredClone(book);
  forged.sheets[0].root.children[0].files[0].hash = 'a'.repeat(64);
  expect(await copy?.replace(Buffer.from(JSON.stringify(forged)))).toBe('invalid');
  library.create('Other map');
  book.sheets[1].root.topic = 'New budget';
  book.sheets[1].root.children = [{ id: 'line1', topic: 'Fees' }];
  expect(await copy?.replace(Buffer.from(JSON.stringify(book)))).toBe('saved');
  expect(map.file.active).toBe('budget');
  expect(map.topic('line1')?.topic).toBe('Fees');
  expect(map.topic('a')?.files).toEqual([attachment]);
  expect(library.current()?.file.name).toBe('Other map');
  expect(assets.write).not.toHaveBeenCalled();
  expect(await copy?.replace(Buffer.from(String(copy?.bytes)))).toBe('changed');
});

it('rejects stale map data even if another tab kept the same cloud revision', async () => {
  const { library, data } = setup();
  library.create('Example');
  const map = library.current()!;
  const source = mapDocumentSource(library, map.file.id!);
  const copy = await source.read(signal);
  const key = workbookKey(library.options.scope, map.file.id);
  const disk = JSON.parse(data.get(key)!);
  disk.tree.topic = 'Another edit';
  data.set(key, JSON.stringify(disk));
  expect(await copy?.replace(Buffer.from(JSON.stringify(slides)))).toBe('changed');
  expect(await source.read(signal)).toBeUndefined();
  expect(JSON.parse(data.get(key)!).tree.topic).toBe('Another edit');
});

it('references all map sheets with attachment metadata but no linked originals or sync state', () => {
  const { library, assets } = setup();
  const read = vi.spyOn(assets, 'read');
  library.create('项目规划');
  const file = library.current()!;
  file.editBook(slides, 'budget');
  read.mockClear();
  const copy = mapReferenceFile(file.tree, library.displayName(file));
  expect(copy.name).toBe('项目规划.json');
  const { sheets } = JSON.parse(copy.bytes);
  expect(sheets.map((sheet: { name: string }) => sheet.name)).toEqual(['路线图', '预算']);
  expect(sheets[0].root.children[0].files).toEqual([attachment]);
  expect(sheets[1].root.topic).toBe('予算 🧮');
  expect(copy.bytes).not.toMatch(/private-device|private-scope|replicas|revision|dirty/);
  expect(read).not.toHaveBeenCalled();
  file.close();
});

async function exported() {
  const { library, originals } = setup();
  library.create('项目规划');
  const file = library.current()!;
  file.editBook(slides, 'budget');
  originals.set(hash, bytes);
  const result = await exportRmind(file, 'fallback', signal);
  file.close();
  return result;
}

it('opens an independently encoded RMIND v1 file with UTF-8 text and an embedded original', () => {
  // Fixed length, digest and manifest keep this check independent of the current writer.
  const original = '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824';
  const manifest = '{"name":"初版","active":"r","sheets":[{"name":"","layout":"both",'
    + '"root":{"id":"r","topic":"季度目标","files":[{"hash":"' + original + '",'
    + '"name":"hello.txt","size":5,"mime":"text/plain"}]},"canvas":{},"marks":[],"arrows":[],"groups":[]}]}';
  const archive = Buffer.concat([
    Buffer.from('524d494e440100000123', 'hex'),
    Buffer.from('037120f741d0bdf88c114972806490e6c3276d77c1945da6a616a46274e191f7', 'hex'),
    Buffer.from(manifest), Buffer.from('hello'),
  ]);
  const map = importRmind(archive);
  expect(map).toMatchObject({ name: '初版', active: 'r', tree: { id: 'r', topic: '季度目标' } });
  expect(mapFiles(map.tree).get(original)?.name).toBe('hello.txt');
  expect(new TextDecoder().decode(map.assets.get(original))).toBe('hello');
});

it('round trips a portable multi-sheet map, deduplicating bytes and excluding account and sync state', async () => {
  const file = await exported();
  expect(file.name).toBe('项目规划.rmind');
  expect(file.mime).toBe('application/vnd.remoteai.rmind');
  expect(new TextDecoder().decode(file.bytes.slice(0, 5))).toBe('RMIND');
  expect(file.bytes[5]).toBe(1);
  expect(new TextDecoder().decode(file.bytes)).not.toMatch(/private-device|private-scope|replicas|revision|dirty/);
  const offset = new DataView(file.bytes.buffer).getUint32(6) + 42;
  expect(file.bytes.subarray(offset)).toEqual(bytes);
  const padded = new Uint8Array(file.bytes.length + 5);
  padded.set(file.bytes, 5);
  const map = importRmind(padded.subarray(5));
  expect(map.tree).toEqual(encodeBook(slides));
  expect(map.active).toBe('budget');
  expect(map.assets.get(hash)).toEqual(bytes);
  const { assets, library, originals } = setup();
  await storeOriginals(map, assets, signal);
  expect(originals.get(hash)?.buffer.byteLength).toBe(bytes.length);
  library.importFile(map.name, map.tree, map.active);
  const fresh = new MapLibrary(library.options);
  await fresh.refresh();
  const restored = fresh.entries[0];
  expect(restored.file).toMatchObject({ name: '项目规划', active: 'budget', revision: 0 });
  expect((await exportRmind(restored, 'fallback', signal)).bytes).toEqual(file.bytes);
});

it('recognizes extensions case-insensitively and rejects non-map files and oversized input before reading', () => {
  expect(() => checkMapFile('My.XMind', 16 * MiB)).not.toThrow();
  expect(() => checkMapFile('My.RMIND', maxRmindBytes)).not.toThrow();
  expect(() => checkMapFile('My.xmind.exe', 2)).toThrow('mapFileType');
  expect(() => checkMapFile('draft.rmind', 0)).toThrow('importFailed');
  expect(() => checkMapFile('file.xmind', 16 * MiB + 1)).toThrow('mapFileTooLarge');
  expect(() => checkMapFile('file.rmind', maxRmindBytes + 1)).toThrow('mapFileTooLarge');
});

it('rejects unknown versions, truncated, tampered or extra data, even if the attachment is cached', async () => {
  const file = await exported();
  for (const index of [0, 5, 6, 10, 42, file.bytes.length - 1]) {
    const broken = file.bytes.slice();
    broken[index] ^= 1;
    expect(() => importRmind(broken)).toThrow(index === 5 ? 'rmindVersion' : undefined);
  }
  expect(() => importRmind(file.bytes.slice(0, -1))).toThrow();
  expect(() => importRmind(new Uint8Array([...file.bytes, 0]))).toThrow();
  const bad = file.bytes.slice();
  const text = Buffer.from(bad.buffer);
  text.write('../bad.pdf', text.indexOf('报告.pdf'), 'utf8');
  bad.set(sha256(bad.subarray(42, 42 + text.readUInt32BE(6))), 10);
  expect(() => importRmind(bad)).toThrow();
});

it('never exports placeholders when an original is missing or corrupt', async () => {
  const { library, originals } = setup();
  vi.spyOn(library.options.peers, 'download').mockRejectedValue(new Error('offline'));
  library.create('Test');
  const file = library.current()!;
  file.editBook(slides, 'budget');
  for (const corrupt of [undefined, new Uint8Array(bytes.length)]) {
    if (corrupt) originals.set(hash, corrupt);
    await expect(exportRmind(file, 'fallback', signal)).rejects.toThrow('missingOriginals');
  }
  file.close();
});

it('fetches a missing original once and exports the snapshot taken before a concurrent edit', async () => {
  const { library, originals } = setup();
  library.create('活动记录');
  const controller = library.current()!;
  const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 0, 1, 2, 3);
  const image = { name: 'photo.png', hash: digest(png), size: png.length, mime: 'image/png' };
  const tree = { id: 'root', topic: '出发', files: [image, attachment] };
  originals.set(hash, bytes);
  controller.edit(tree);
  const download = vi.spyOn(library.options.peers, 'download').mockImplementation(async (_, sink) => {
    controller.edit({ id: 'root', topic: '到达' });
    await sink.write(fromByteArray(png));
    return sink.finish();
  });
  const [archive] = await Promise.all([exportRmind(controller, 'fallback', signal), controller.images.original(image)]);
  const restored = importRmind(archive.bytes);
  expect(restored.tree).toEqual(tree);
  expect([...restored.assets.keys()]).toEqual([hash, image.hash].sort());
  expect(restored.assets.get(image.hash)).toEqual(png);
  expect(restored.assets.get(hash)).toEqual(bytes);
  expect(download).toHaveBeenCalledOnce();
  expect(controller.tree.topic).toBe('到达');
  controller.close();
});

it('imports once, keeps the existing map on storage failure and never overwrites names', async () => {
  const file = await exported();
  const { library, write, session, send } = setup();
  library.create('项目规划');
  const first = library.current()!;
  const pick = vi.fn(async () => file);
  const files = session(pick);
  write.mockImplementationOnce(() => { throw new Error('quota'); });
  files.receive({ type: 'importMap' });
  await vi.waitFor(() => expect(send).toHaveBeenCalledWith({ type: 'hint', key: 'fileError' }));
  expect(library.entries).toEqual([first]);
  expect(library.current()).toBe(first);
  files.receive({ type: 'importMap' });
  files.receive({ type: 'importMap' });
  await vi.waitFor(() => expect(library.current()?.file.name).toBe('项目规划 2'));
  expect(pick).toHaveBeenCalledTimes(2);
  expect(first.tree.topic).toBe('Idea');
  expect(mapFiles(library.current()!.tree).get(hash)?.size).toBe(bytes.length);
  expect(library.entries).toHaveLength(2);
});

it('does not write originals on cancelled append or accept stale replies after leaving', async () => {
  const file = await exported();
  const { library, assets, session, send } = setup();
  library.create('Work');
  const files = session(async () => file);
  files.receive({ type: 'importXmind' });
  await vi.waitFor(() => expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: 'previewSheets' })));
  const { token } = send.mock.calls[0][0];
  files.receive({ type: 'mapFileReply', token, accept: false });
  await Promise.resolve();
  files.close();
  files.receive({ type: 'mapFileReply', token, accept: true });
  expect(assets.write).not.toHaveBeenCalled();
  expect(library.entries).toHaveLength(1);
  const next = session(async () => file);
  next.receive({ type: 'dropMap', name: 'copy.rmind', data: fromByteArray(file.bytes) });
  next.close();
  await Promise.resolve();
  expect(library.entries).toHaveLength(1);
  expect(assets.write).not.toHaveBeenCalled();
});

it('refuses to switch or export a stale copy after a failed save', async () => {
  const { library, session, download, send } = setup();
  library.create('Work');
  const current = library.current()!;
  current.report(new Error(), true);
  const pick = vi.fn();
  const files = session(pick);
  for (const type of ['importMap', 'exportRmind']) {
    files.receive({ type });
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith({ type: 'hint', key: 'unsavedMap' }));
    send.mockClear();
  }
  expect(pick).not.toHaveBeenCalled();
  expect(download).not.toHaveBeenCalled();
  expect(library.current()).toBe(current);
});

it('reopens a library session without reviving its cancelled picker', async () => {
  const { library, download, send } = setup();
  const file = await exported();
  let resolve!: (value: ExportFile) => void;
  const pending = new Promise<ExportFile>(done => { resolve = done; });
  const pick = vi.fn().mockResolvedValueOnce(pending).mockResolvedValueOnce(file);
  const view = librarySession({
    appearance: () => ({ dark: false, size: 14, text: displayText }),
    files: { library, send, download, pick, text: displayText } });
  const close = view.open();
  view.receive({ type: 'importMap' });
  close();
  const dispose = view.open();
  resolve(file);
  await pending;
  expect(library.entries).toHaveLength(0);
  view.receive({ type: 'importMap' });
  await vi.waitFor(() => expect(library.current()?.file.name).toBe('项目规划'));
  expect(pick).toHaveBeenCalledTimes(2);
  dispose();
});

it('numbers imports against the visible title of older maps that predate file names', async () => {
  const { library, data, session } = setup();
  data.set(workbookKey(library.options.scope), JSON.stringify({
    tree: { id: 'root', topic: '项目规划' }, revision: 0, dirty: false,
  }));
  await library.refresh();
  const file = await exported();
  session(async () => file).receive({ type: 'importMap' });
  await vi.waitFor(() => expect(library.current()?.file.name).toBe('项目规划 2'));
  expect(library.entries.map(entry => library.displayName(entry)).sort()).toEqual(['项目规划', '项目规划 2']);
});

it('ignores unrelated Xmind replies and rejects a decoded workbook that references private originals', async () => {
  const { library, session, send, assets } = setup();
  const files = session(async () => ({ bytes, mime: '', name: 'draft.XMIND' }));
  expect(files.receive({ type: ['importMap'] })).toBe(false);
  files.receive({ type: 'importMap' });
  await vi.waitFor(() => expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: 'readXmind' })));
  const { token } = send.mock.calls[0][0];
  files.receive({ type: 'mapFileReply', token: token + 1, active: 'budget', ...slides });
  expect(send).toHaveBeenCalledTimes(1);
  files.receive({ type: 'mapFileReply', token, active: 'budget', ...slides });
  await vi.waitFor(() => expect(send).toHaveBeenCalledWith({ type: 'hint', key: 'importFailed' }));
  expect(library.entries).toHaveLength(0);
  expect(assets.write).not.toHaveBeenCalled();
});

it('rejects a nested workbook and leaves the library unchanged when attachment storage fails', async () => {
  expect(() => encodeBook({ sheets: [{ name: '', layout: 'both',
    root: { id: 'remoteai_workbook_v2', topic: 'RemoteAI/MindMap/2' } }] })).toThrow();
  const { assets, library, send, session } = setup();
  vi.mocked(assets.write).mockRejectedValueOnce(new Error('quota'));
  const file = await exported();
  session(async () => file).receive({ type: 'importMap' });
  await vi.waitFor(() => expect(send).toHaveBeenCalledWith({ type: 'hint', key: 'fileError' }));
  expect(library.entries).toHaveLength(0);
});

it('consumes each request from Downloads once after the editor is ready and keeps the original intact', async () => {
  const { library, session, originals } = setup();
  library.create('项目规划');
  const original = library.current()!;
  const file = await exported();
  const pick = vi.fn(), read = vi.fn(async () => file);
  library.openDownload(read);
  const view = session(pick);
  expect(read).not.toHaveBeenCalled();
  expect(view.receive({ type: 'ready' })).toBe(false);
  view.receive({ type: 'ready' });
  await vi.waitFor(() => expect(library.current()?.file.name).toBe('项目规划 2'));
  expect(library.current()?.file.active).toBe('budget');
  expect(read).toHaveBeenCalledOnce();
  expect(pick).not.toHaveBeenCalled();
  expect(original.file.name).toBe('项目规划');
  expect(originals.get(hash)).toEqual(bytes);
  expect(library.takeDownload()).toBeUndefined();
});

it('cancels a slow download read when leaving the view without importing on the next visit', async () => {
  const { library, session } = setup();
  const file = await exported();
  const read = vi.fn(async (_signal: AbortSignal) => file);
  library.openDownload(read);
  const view = session(vi.fn());
  view.receive({ type: 'ready' });
  view.close();
  expect(read.mock.calls[0][0].aborted).toBe(true);
  await Promise.resolve();
  session(vi.fn()).receive({ type: 'ready' });
  expect(read).toHaveBeenCalledOnce();
  expect(library.entries).toHaveLength(0);
});

it('reports a full download history without announcing success, then permits retry', async () => {
  const { library, session, download, send } = setup();
  library.create('项目规划');
  const files = session(vi.fn());
  download.mockRejectedValueOnce(new Error('client.downloads.browser.limit'));
  files.receive({ type: 'exportRmind' });
  await vi.waitFor(() => expect(send).toHaveBeenLastCalledWith({ type: 'hint', key: 'downloadsFull' }));
  expect(send).not.toHaveBeenCalledWith({ type: 'hint', key: 'exported' });
  files.receive({ type: 'exportRmind' });
  await vi.waitFor(() => expect(send).toHaveBeenLastCalledWith({ type: 'hint', key: 'exported' }));
});

it('supplies import, export and drop labels from the offline catalogs in all supported languages', () => {
  const imports = new Set<string>();
  for (const language of ['zh', 'ja', 'en', 'ru'] as const) {
    const labels: Record<string, string> = editorLabels(key =>
      translateMessage(language, key as 'client.mindMap.title'));
    expect(labels.dropMap).toContain('.xmind');
    expect(labels.dropMap).toContain('.rmind');
    expect(labels.exportRmind).toContain('.rmind');
    expect(labels.importMap).toBeTruthy();
    expect(labels.exported).toBe(translateMessage(language, 'client.downloads.addedToDownloads'));
    expect(labels.downloadsFull).toBe(translateMessage(language, 'client.downloads.browser.limit'));
    imports.add(labels.importMap);
  }
  expect(imports.size).toBe(4);
});

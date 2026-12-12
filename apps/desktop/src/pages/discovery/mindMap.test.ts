import { expect, it } from 'vitest';
import { handleEditor, type EditorActions } from '../../../../../shared/mind-map/bridge';
import { exportedFile, pastedImage } from '../../../../../shared/mind-map/editorFiles';
import { editorSession } from '../../../../../shared/mind-map/editorSession';
import { MapController } from '../../../../../shared/mind-map/controller';
import { decodeBook, encodeBook } from '../../../../../shared/mind-map/workbook';
import { editorLabels, fitsMapRequest, mapFiles } from '../../../../../shared/mind-map/model';
import { translateMessage } from '../../../../../shared/localization/messages';
import { cleanTree, type MapReply, type MapUpdate, type MapAssets } from '../../../../../shared/mind-map/model';
import { digest, receiveMapFile } from '../../../../../shared/mind-map/transfer';
import type { LoungeAttachmentManager } from '../../../../../shared/lounge/attachmentManager';
import type { AttachmentSink } from '../../../../../shared/lounge/attachments';

function fixture(exchange?: (request: MapUpdate) => Promise<MapReply>) {
  let text: string | null = null;
  const files = new Map<string,Uint8Array>();
  const assets: MapAssets = { has: async key => files.has(key), read: async key => files.get(key),
    write: async (key,bytes) => { files.set(key,bytes); } };
  const options = { assets, scope:'test', device:'Device-A', root:'root', exchange,
    peers: {} as LoungeAttachmentManager, read: () => text, write: (_: string,value: string) => { text = value; } };
  return { assets, controller:new MapController(options), restore: () => new MapController(options) };
}
const reply = (topic:string, revision:number):MapReply => ({
  document: { id:'root',topic }, revision, conflict:false, replicas:{},
});
it('keeps an edit made while the first cloud read is in flight', async () => {
  let finish!: (value:MapReply)=>void;
  const { controller,restore } = fixture(() => new Promise(resolve => { finish=resolve; }));
  const reading = controller.sync();
  controller.edit({id:'root',topic:'offline draft'});
  finish(reply('other device',2)); await reading;
  expect(controller.state.conflict).toBe(true);
  expect(restore().tree.topic).toBe('offline draft');
});
it('publishes only attachment metadata and restores source devices offline',async () => {
  const requests:MapUpdate[]=[];
  const bytes=new Uint8Array([1,2,3]), hash=digest(bytes);
  const { controller,restore }=fixture(async request => {
    requests.push(request);
    return { ...reply('root',1),document:request.document ?? controller.tree,replicas:{[hash]:['Device-A']} };
  });
  await controller.attach('root',{name:'notes.txt',size:3,mime:'text/plain'},bytes);
  await controller.sync();
  expect(requests.some(request=>request.document?.files?.[0].hash===hash)).toBe(true);
  expect(requests.every(request=>!JSON.stringify(request).includes('AQID'))).toBe(true);
  expect(restore().state.replicas[hash]).toEqual(['Device-A']);
});
it('discards interrupted or corrupt transfers before publishing a replica',async () => {
  const { assets }=fixture();
  const hash=digest(new Uint8Array([1,2,3])), file={hash,name:'file',size:3,mime:''};
  for (const data of ['AQI=', 'AQIE']) {
    const peers={ download: async (_:unknown,sink:AttachmentSink)=>{ await sink.write(data); return sink.finish(); } };
    await expect(receiveMapFile(file,assets,peers as unknown as LoungeAttachmentManager,
      new AbortController().signal)).rejects.toThrow();
    expect(await assets.has(hash)).toBe(false);
  }
});
it('only passes plain text and local attachment references into the renderer',()=>{
  const unsafe={id:'root',topic:'<test>',dangerouslySetInnerHTML:'<test>',image:{url:'https://invalid.example'}};
  expect(cleanTree(unsafe)).toEqual({id:'root',topic:'<test>'});
});

function workbook() {
  return { sheets: [
    { name: 'A', layout: 'both', root: { id: 'root', topic: 'Older map' } },
    { name: 'B', layout: 'left', root: { id: 'logic', topic: 'Ideas', children: [
      { id: 'c1', topic: 'One', expanded: false }, { id: 'c2', topic: 'Two' },
    ] }, marks: [{ id: 'c1', note: '📌'.repeat(4000), style: { fill: '#993399', position: 'fixed' } }],
    arrows: [{ id: 'a', from: 'c1', to: 'c2', label: 'related', delta1: { x: -17, y: 29 } }],
    groups: [{ id: 'g', kind: 'summary', members: ['c1', 'c2'], label: 'Overview' }] },
  ] };
}

it('round trips multiple sheets through the existing plain-tree protocol and offline cache', async () => {
  const book = workbook();
  const { controller, restore } = fixture();
  expect(decodeBook(controller.tree)).toBeUndefined();
  controller.editBook(book, 'logic');
  const wire = controller.tree;
  expect(cleanTree(wire)).toEqual(wire);
  expect(wire.children!.length).toBeGreaterThan(3);
  expect(wire.children!.every(node => new TextEncoder().encode(node.topic).length <= 16384)).toBe(true);
  const restored = restore();
  const sheet = decodeBook(restored.tree)!.sheets[1];
  expect(sheet.marks[0].style).toEqual({ fill: '#993399' });
  expect(sheet.marks[0].note).toBe(book.sheets[1].marks![0].note);
  expect(sheet.groups).toEqual(book.sheets[1].groups);
  expect(sheet.arrows).toEqual(book.sheets[1].arrows);
  expect(restored.editorDocument).toMatchObject({ active: 'logic' });
  controller.activate('root');
  await controller.attach('c2', { name: 'diagram.png', mime: 'image/png', size: 2 }, new Uint8Array([3, 4]));
  const saved = restore();
  expect(saved.editorDocument).toMatchObject({ active: 'root' });
  const sheets = decodeBook(saved.tree)!.sheets;
  expect(mapFiles(sheets[0].root).size).toBe(0);
  expect(mapFiles(sheets[1].root).size).toBe(1);
  expect(mapFiles(saved.tree).size).toBe(1);
});

it('does not mistake switching sheets during a sync for a new edit', async () => {
  let finish!: (value:MapReply)=>void;
  const { controller, restore } = fixture(() => new Promise(resolve => { finish = resolve; }));
  controller.editBook(workbook(), 'logic');
  const sending = controller.sync();
  controller.activate('root');
  finish({ revision: 1, conflict: false, replicas: {}, document: controller.tree });
  await sending;
  expect(controller.state.status).toBe('synced');
  expect(restore().editorDocument).toMatchObject({ active: 'root' });
});

it('rejects duplicate topic IDs, dangling references and unsafe settings without replacing the saved document', () => {
  const { controller } = fixture();
  controller.editBook(workbook(), 'logic');
  const previous = controller.tree;
  const book = workbook();
  const sheet = book.sheets[1];
  for (const patch of [{ root: book.sheets[0].root }, { canvas: { background: 'url(https://invalid)' } },
    { layout: 'unknown' }, { marks: [{ id: 'c1', style: { width: 99999 } }] },
    { arrows: [{ id: 'a', from: 'root', to: 'c2', label: 'wrong sheet' }] }]) {
    expect(() => controller.editBook({ sheets: [book.sheets[0], { ...sheet, ...patch }] }, 'logic')).toThrow();
  }
  expect(controller.tree).toBe(previous);
  expect(() => encodeBook({ sheets: [] })).toThrow();
  expect(() => decodeBook({ ...previous, children: previous.children!.slice(0, -1) })).toThrow();
});

it('retains task schedules but refuses loops and predecessors in a different sheet', () => {
  const sheet = workbook().sheets[1];
  const encode = (marks: unknown[]) => encodeBook({ sheets: [{ ...sheet, marks }] });
  const first = { id: 'c1', assignee: '张三', due: '2026-12-20' };
  const second = { id: 'c2', predecessor: 'c1', hideTask: true };
  expect(decodeBook(encode([first, second]))!.sheets[0].marks).toEqual([first, second]);
  expect(() => encode([{ ...first, predecessor: 'c2' }, second])).toThrow();
  expect(() => encode([{ ...first, predecessor: 'c1' }])).toThrow();
  expect(() => encode([{ ...second, predecessor: 'root' }])).toThrow();
  expect(() => encode([{ ...first, assignee: '人'.repeat(101) }])).toThrow();
});

it('loads translated offline labels and complete templates in every client language', () => {
  for (const locale of ['zh', 'ja', 'ru', 'en'] as const) {
    const labels = editorLabels(key => translateMessage(locale, key as 'client.mindMap.title'));
    expect(Object.values(labels).some(value => value.startsWith('client.'))).toBe(false);
    expect(labels).toMatchObject({
      branchName: expect.stringContaining('{n}'), logic: expect.any(String), saveSheetAs: expect.any(String),
      taskCycle: expect.any(String), filterTopics: expect.any(String), quickStyle: expect.any(String),
    });
  }
});

it('keeps an oversized local workbook and resumes cloud uploads after a smaller edit', async () => {
  const requests: MapUpdate[] = [];
  const { controller, restore } = fixture(async request => {
    requests.push(request);
    return { ...reply('synced', 1), document: request.document! };
  });
  for (const topics of [['汉'.repeat(5500)], Array(50).fill('字'.repeat(4000))]) {
    const root = { id: 'root', topic: 'local', children: topics.map((topic, i) => ({ id: 'n' + i, topic })) };
    controller.editBook({ sheets: [{ name: 'Big', root, layout: 'right' }] }, 'root');
    await controller.sync();
    expect(requests).toHaveLength(0);
    expect(controller.state.status).toBe('tooLarge');
    expect(decodeBook(restore().tree)!.sheets[0].root).toEqual(root);
  }
  controller.editBook(workbook(), 'logic');
  await controller.sync();
  expect(requests).toHaveLength(1);
  expect(controller.state.status).toBe('synced');
  expect(fitsMapRequest({ revision: 0, device: 'phone', have: Array(257).fill('0'.repeat(64)) })).toBe(false);
  const files = Array.from({ length: 257 }, (_, index) =>
    ({ name: 'one', mime: '', size: 1, hash: index.toString(16).padStart(64, '0') }));
  expect(fitsMapRequest({ revision: 0, device: 'd', document: { id: 'root', topic: '', files } })).toBe(false);
});

function mockEditor() {
  const calls: unknown[] = [];
  const actions: EditorActions = {
    ready() {}, back() {}, send: value => calls.push(value),
    link: async value => calls.push(value), copy: async value => calls.push(value),
    open: async file => { calls.push(file); }, pick: request => { calls.push(request); },
    voice: { start: async () => {}, cancel() {}, stop() {} },
    thumbnail: async () => null, download: async file => { calls.push(file); },
  };
  return { calls, actions };
}

it('only opens the confirmed, stored web address and checks picker targets against real topics', async () => {
  const { controller } = fixture();
  const { calls, actions } = mockEditor();
  const book = workbook(), url = 'https://example.test/page';
  const edit = (link: string) => {
    const sheet = { ...book.sheets[1], marks: [{ id: 'c1', link }] };
    controller.editBook({ sheets: [sheet] }, 'logic');
  };
  for (const address of ['javascript:bad', 'https://user:pw@example.test', 'file:///local', 'http://a b']) {
    expect(() => edit(address)).toThrow();
  }
  edit(url);
  const send = (data: unknown) => handleEditor(controller, data, actions);
  await send({ type: 'link', id: 'c1', url: 'https://unexpected.test' });
  await send({ type: 'link', id: 'c1', url });
  await send({ type: 'attach', id: 'remoteai_index_0', kind: 'audio' });
  await send({ type: 'attach', id: 'c2', kind: 'image' });
  await send({ type: 'copyOutline', text: 'Outline' });
  expect(calls).toEqual([{ type: 'hint', key: 'linkMissing' }, url, { id: 'c2', kind: 'image' },
    'Outline', { type: 'hint', key: 'copied' }]);
});

it('never echoes an edit back into the frame and keeps unsaved status until the next successful edit', async () => {
  const { controller, restore } = fixture();
  const { calls, actions } = mockEditor();
  const session = editorSession(controller, actions, () => ({ size: 14, dark: false, text: key => key }));
  const close = session.open();
  session.receive({ type: 'ready' });
  calls.length = 0;
  session.receive({ type: 'edit', active: 'logic', book: workbook() });
  expect(calls.at(-1)).not.toHaveProperty('book');
  const previous = controller.tree;
  session.receive({ type: 'edit', active: 'c1', book: workbook() });
  await controller.sync();
  expect(controller.state.status).toBe('saveError');
  expect(restore().tree).toEqual(previous);
  session.receive({ type: 'edit', active: 'root', book: workbook() });
  expect(controller.state.status).toBe('local');
  session.receive({ type: 'ready' });
  expect(calls.at(-1)).toMatchObject({ active: 'root', book: { sheets: [{ name: 'A' }, { name: 'B' }] } });
  close();
});

it('keeps summary children in the correct sheet and validates the output format', () => {
  const book = workbook();
  const sheet = book.sheets[1];
  const root = { ...sheet.root, children: [...sheet.root.children!, { id: 'c3', topic: 'Next' }] };
  const group = { ...sheet.groups![0], subtopics: ['c3'], thickness: 3, stroke: 'dashed' };
  const wire = encodeBook({ sheets: [{ ...sheet, root, groups: [group] }] });
  expect(decodeBook(wire)!.sheets[0].groups).toEqual([group]);
  expect(() => encodeBook({ sheets: [{ ...sheet, groups: [group] }] })).toThrow();
  expect(exportedFile({ title: '../计划', data: 'AQID', format: 'xmind' }).name).toBe('计划.xmind');
  expect(() => exportedFile({ data: 'AQID', format: 'html' })).toThrow();
  expect(() => exportedFile({ data: 'invalid data', format: 'md' })).toThrow();
  expect(() => exportedFile({ data: 'A===', format: 'md' })).toThrow();
});

it('only accepts image pastes with supported file signatures', () => {
  for (const [data, mime] of [['iVBORw0KGgo=', 'image/png'], ['/9j/', 'image/jpeg'],
    ['R0lGODlh', 'image/gif'], ['UklGRgAAAABXRUJQ', 'image/webp']]) {
    expect(pastedImage(data).mime).toBe(mime);
  }
  expect(() => pastedImage('PHN2Zy8+')).toThrow();
  expect(() => pastedImage('ZmFrZS5naWY=')).toThrow();
});

it('supports single-tree hosts without allowing a stale tree edit to overwrite a workbook', async () => {
  const { controller, restore } = fixture();
  const calls: unknown[] = [];
  const send = (message: unknown) => handleEditor(controller, message, {
    ready() {}, back() {}, thumbnail: async () => 'data:image/png;base64,AQ==',
    preview: data => calls.push(data), open: async file => { calls.push(file); },
    attach: async id => { calls.push(id); },
  });
  const file = { name: 'image.png', hash: 'a'.repeat(64), mime: 'image/png', size: 1 };
  const tree = { id: 'root', topic: 'Before upgrade', files: [file] };
  await send({ type: 'edit', tree });
  await send({ type: 'attach', id: 'root' });
  await send({ type: 'preview', id: 'root', ...file });
  await send({ type: 'open', id: 'root', ...file });
  expect(calls).toEqual(['root', { type: 'preview', hash: file.hash, url: 'data:image/png;base64,AQ==' }, file]);
  expect(restore().tree).toEqual(tree);
  controller.editBook(workbook(), 'logic');
  const previous = controller.tree;
  await send({ type: 'edit', tree });
  expect(controller.state.status).toBe('saveError');
  expect(restore().tree).toEqual(previous);
});

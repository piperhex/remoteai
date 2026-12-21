import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { isDirty, ProjectDocuments } from '../../../../shared/project-browser/documents';
import { handleBrowserRequest } from '../../../../shared/project-browser/nativeBridge';
import { createProjectBrowserClient, PROJECT_FILE_CHUNK_BYTES, type ProjectBrowserClient,
  type ProjectBrowserRequest, type ProjectDocument } from '../../../../shared/project-browser/protocol';
import type { EditorCommand } from '../../../../shared/workbooks/protocol';

const file = { cwd: '/project', path: '/project/Report.XLSX' };
const data = (version: number) => Buffer.from([80, 75, 3, 4, version]);
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const metadata = (bytes: Buffer): ProjectDocument => ({
  path: file.path, kind: 'workbook', size: bytes.length, revision: hash(bytes), readOnly: false,
});
const document = (version: number) => ({ ...metadata(data(version)), workbookData: data(version).toString('base64') });
const services = (): ProjectBrowserClient => ({
  list: vi.fn(), save: vi.fn(), mutate: vi.fn(), read: async () => document(1),
  saveWorkbook: vi.fn(async ({ workbookData }) => metadata(Buffer.from(workbookData, 'base64'))),
});

it('reads and stages verified workbook ranges and never mixes bytes from two revisions', async () => {
  const bytes = Buffer.concat([data(2), Buffer.alloc(PROJECT_FILE_CHUNK_BYTES, 92)]);
  const first = bytes.subarray(0, PROJECT_FILE_CHUNK_BYTES);
  const last = bytes.subarray(PROJECT_FILE_CHUNK_BYTES);
  const blocks: Buffer[] = [];
  let replaced = false;
  const client = createProjectBrowserClient(async <T,>(input: ProjectBrowserRequest): Promise<T> => {
    if (input.operation === 'projectFileRead') {
      if (input.chunk) {
        expect(input.window).toBeUndefined();
        expect(input.chunk).toEqual({ offset: first.length, length: last.length });
        return { data: (replaced ? data(8) : last).toString('base64') } as T;
      }
      expect(input).toMatchObject({ workbook: true, workbookPackage: true });
      return { ...metadata(bytes), workbookPackage: true, data: first.toString('base64') } as T;
    }
    if (input.operation !== 'projectFileWrite' || !('upload' in input)) throw new Error('expected upload');
    expect(input.upload.workbook).toBe(true);
    expect(input).not.toHaveProperty('workbookData');
    expect(input.upload.offset).toBe(blocks.length ? first.length : 0);
    blocks.push(Buffer.from(input.upload.data, 'base64'));
    return (input.upload.finish ? metadata(bytes) : { received: first.length }) as T;
  });
  const loaded = await client.read(file);
  expect(loaded.workbookData).toBe(bytes.toString('base64'));
  const saved = await client.saveWorkbook!({ ...file, revision: hash(data(1)), workbookData: loaded.workbookData! });
  expect(saved.revision).toBe(loaded.revision);
  expect(blocks.map(block => block.length)).toEqual([first.length, last.length]);
  expect(Buffer.concat(blocks).equals(bytes)).toBe(true);
  replaced = true;
  await expect(client.read(file)).rejects.toThrow('thisFileChangedElsewhere');
});

it('retains the sparse editor when an older host has no package capability', async () => {
  const legacy = { ...metadata(data(1)), sheets: [{ name: 'sheet', readOnly: false, cells: {}, locked: [] }] };
  const client = createProjectBrowserClient(async <T,>() => legacy as T);
  const store = new ProjectDocuments(client, file.cwd);
  await store.open(file.path);
  expect(store.workbook(file.path)).toBeUndefined();
  store.editCell(file.path, { address: 'A2', sheet: 0, kind: 'text', value: 'edit' });
  expect(store.get(file.path)?.edits?.[0]?.value).toBe('edit');
});

function mount(store: ProjectDocuments) {
  const commands: EditorCommand[] = [];
  const save = vi.fn();
  const view = store.workbook(file.path)!.view('Report.XLSX', save);
  const detach = view.library.attach(command => commands.push(command));
  const open = () => commands.filter(command => command.type === 'open').at(-1)!;
  const update = (revision: number, request?: number) => {
    const { key } = open();
    view.receive({ type: 'dirty', key });
    view.receive({ type: 'snapshot', key, revision, sheet: 1, bytes: data(revision + 1), request });
  };
  return { commands, view, save, open, update, detach };
}

it('flushes unfinished edits and keeps later edits dirty when an earlier save finishes', async () => {
  const client = services();
  let finish!: (reply: ProjectDocument) => void;
  client.saveWorkbook = vi.fn(() => new Promise<ProjectDocument>(resolve => { finish = resolve; }));
  const store = new ProjectDocuments(client, file.cwd);
  await store.open(file.path);
  const { commands, view, open, update } = mount(store);
  const { key } = open();
  view.receive({ type: 'draft', key, editing: true });
  expect(isDirty(store.get(file.path)!)).toBe(true);
  const saving = store.save(file.path);
  const flush = commands.find(command => command.type === 'flush')!;
  expect(client.saveWorkbook).not.toHaveBeenCalled();
  update(1, flush.request);
  await vi.waitFor(() => expect(client.saveWorkbook).toHaveBeenCalledWith({
    ...file, revision: hash(data(1)), workbookData: document(2).workbookData,
  }));
  expect(await store.save(file.path)).toBe(false);
  update(2);
  finish(metadata(data(2)));
  expect(await saving).toBe(true);
  expect(commands).toContainEqual({ type: 'saved', key, revision: 1 });
  const tab = store.get(file.path)!;
  expect(tab.document?.revision).toBe(hash(data(2)));
  expect(tab.workbook?.data).toBe(document(3).workbookData);
  expect(isDirty(tab)).toBe(true);
  const restored = new ProjectDocuments(services(), file.cwd, JSON.parse(JSON.stringify(store.getSnapshot())));
  expect(await restored.save(file.path)).toBe(true);
  expect(restored.get(file.path)?.document?.revision).toBe(hash(data(3)));
  expect(client.save).not.toHaveBeenCalled();
});

it('shares a checkpoint across panes, ignores stale events and isolates reloads and read-only sources', async () => {
  const client = services();
  const store = new ProjectDocuments(client, file.cwd);
  await store.open(file.path);
  const a = mount(store);
  const b = mount(store);
  const old = b.open();
  a.update(1);
  expect(b.open().key).not.toBe(old.key);
  expect(b.open().bytes).toEqual(Uint8Array.from(data(2)));
  b.view.receive({ type: 'dirty', key: old.key });
  expect(store.get(file.path)?.workbook?.pending).toBe(false);
  b.update(2);
  expect(a.open().bytes).toEqual(Uint8Array.from(data(3)));
  client.read = async () => ({ ...document(5), readOnly: true });
  await store.reload(file.path);
  a.update(4);
  const locked = mount(store);
  expect(locked.open().preview).toBe('embedded');
  locked.update(1);
  locked.view.receive({ type: 'action', key: locked.open().key, action: 'save' });
  expect(locked.save).not.toHaveBeenCalled();
  expect(isDirty(store.get(file.path)!)).toBe(false);
  expect(store.get(file.path)?.workbook?.data).toBe(document(5).workbookData);
});

it('binds native package writes to the current project and permits only the local runtime offline', async () => {
  const client = services();
  const body = { ...file, cwd: '/', revision: hash(data(1)), workbookData: document(2).workbookData };
  const call = (changes: object, connected = true, action = 'save') => handleBrowserRequest(JSON.stringify({
    type: 'request', id: 1, action, body: { ...body, ...changes },
  }), { client, cwd: file.cwd, connected, workbookScript: async () => 'bundled' });
  expect(await call({})).toHaveProperty('data.revision', hash(data(2)));
  expect(client.saveWorkbook).toHaveBeenCalledWith({ ...body, cwd: file.cwd });
  for (const invalid of [{ path: '/project/x.txt' }, { path: '/project/../private.xlsx' }, { path: '/d/x.xlsx' },
    { workbookData: 'broken' }, { revision: 3 }]) expect(await call(invalid)).toHaveProperty('error');
  expect(await call({}, false)).toHaveProperty('error');
  expect(await call({}, false, 'workbookScript')).toHaveProperty('data', 'bundled');
  expect(client.saveWorkbook).toHaveBeenCalledTimes(1);
});

it('restores the last complete draft after a lost frame and never persists incomplete input', async () => {
  const client = services();
  const store = new ProjectDocuments(client, file.cwd);
  await store.open(file.path);
  const frame = mount(store);
  frame.update(1);
  const key = frame.open().key;
  frame.view.receive({ type: 'draft', key, editing: true });
  const interrupted = JSON.parse(JSON.stringify(store.getSnapshot()));
  const recovered = new ProjectDocuments(client, file.cwd, interrupted);
  expect(await recovered.flushWorkbooks()).toBe(true);
  expect(recovered.get(file.path)?.workbook).toMatchObject({ dirty: true, editing: false });
  expect(recovered.get(file.path)?.error).toContain('unableToSave');
  const flush = store.flushWorkbooks();
  frame.detach();
  expect(await flush).toBe(false);
  expect(await store.flushWorkbooks()).toBe(true);
  expect(store.get(file.path)?.workbook).toEqual(recovered.get(file.path)?.workbook);
  expect(client.saveWorkbook).not.toHaveBeenCalled();
  expect(await recovered.save(file.path)).toBe(true);
  expect(client.saveWorkbook).toHaveBeenCalledWith({ ...file, revision: hash(data(1)),
    workbookData: document(2).workbookData });
});

it('rejects invalid snapshots and leaves a blocked live edit available for correction', async () => {
  const client = services();
  const store = new ProjectDocuments(client, file.cwd);
  await store.open(file.path);
  const { open, view, update } = mount(store);
  const key = open().key;
  view.receive({ type: 'draft', key, editing: true });
  const saving = store.save(file.path);
  view.receive({ type: 'failed', key, reason: 'blocked' });
  expect(await saving).toBe(false);
  expect(store.get(file.path)?.error).toBe('client.workbooks.blocked');
  view.receive({ type: 'dirty', key });
  view.receive({ type: 'snapshot', key, revision: 1, sheet: 0, bytes: new Uint8Array(8) });
  expect(store.get(file.path)?.error).toContain('unableToSave');
  expect(store.get(file.path)?.workbook?.data).toBe(document(1).workbookData);
  expect(client.saveWorkbook).not.toHaveBeenCalled();
  update(2);
  expect(await store.save(file.path)).toBe(true);
  expect(store.get(file.path)?.error).toBe('');
});

it('ends the loading state when an editor fails to import a package', async () => {
  const store = new ProjectDocuments(services(), file.cwd);
  await store.open(file.path);
  const unavailable = vi.fn();
  const view = store.workbook(file.path)!.view('Report.XLSX', vi.fn(), unavailable);
  view.library.attach(command => {
    if (command.type === 'open') view.receive({ type: 'failed', key: command.key, reason: 'importFailed' });
  });
  expect(unavailable).toHaveBeenCalledTimes(1);
  expect(store.get(file.path)?.error).toBe('client.workbooks.importFailed');
  expect(isDirty(store.get(file.path)!)).toBe(false);
});

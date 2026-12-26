import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { isDirty, ProjectDocuments } from '../../../../shared/project-browser/documents';
import { handleBrowserRequest } from '../../../../shared/project-browser/nativeBridge';
import { createProjectBrowserClient, PROJECT_FILE_CHUNK_BYTES, type ProjectBrowserClient,
  type ProjectBrowserRequest, type ProjectDocument, type ProjectFileUpload,
} from '../../../../shared/project-browser/protocol';
import type { PresentationView } from '../../../../shared/project-browser/presentationSession';

const file = { cwd: '/project', path: '/project/Slides.PPTX' };
const data = (version: number) => Buffer.from([80, 75, 3, 4, version]);
const encoded = (version: number) => data(version).toString('base64');
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const metadata = (bytes: Buffer): ProjectDocument => ({
  path: file.path, kind: 'presentation', size: bytes.length, revision: hash(bytes), readOnly: false,
});
const initial = { ...metadata(data(1)), presentationData: encoded(1) };
const services = (document: ProjectDocument = initial): ProjectBrowserClient => ({
  list: vi.fn(), save: vi.fn(), mutate: vi.fn(), read: vi.fn(async () => document),
  savePresentation: vi.fn(async ({ presentationData }) => metadata(Buffer.from(presentationData, 'base64'))),
});
const snapshot = (revision: number) => ({ content: data(revision), revision, keepOriginal: false });
const view = (): PresentationView => ({ getSnapshot: vi.fn(async () => snapshot(2)), save: vi.fn() });

it('verifies every PPTX read and write using the reported full revision across bounded ranges', async () => {
  const bytes = Buffer.concat([data(2), Buffer.alloc(PROJECT_FILE_CHUNK_BYTES, 12)]);
  const first = bytes.subarray(0, PROJECT_FILE_CHUNK_BYTES);
  const last = bytes.subarray(PROJECT_FILE_CHUNK_BYTES);
  const blocks: ProjectFileUpload[] = [];
  let replaced = false;
  const client = createProjectBrowserClient(async <T,>(request: ProjectBrowserRequest): Promise<T> => {
    if (request.operation === 'projectFileRead') {
      if (!request.chunk) {
        expect(request).toMatchObject({ ...file, presentationPackage: true });
        expect(request).not.toHaveProperty('workbookPackage');
        return { ...metadata(bytes), presentationPackage: true, data: first.toString('base64') } as T;
      }
      expect(request).not.toHaveProperty('window');
      expect(request.chunk).toEqual({ offset: first.length, length: last.length });
      return { data: (replaced ? data(8) : last).toString('base64') } as T;
    }
    if (request.operation !== 'projectFileWrite' || !('upload' in request)) throw new Error('Expected upload');
    expect(request).not.toHaveProperty('presentationData');
    expect(request.upload).not.toHaveProperty('workbook');
    expect(request.upload.presentation).toBe(true);
    blocks.push(request.upload);
    return (request.upload.finish ? metadata(bytes) : { received: first.length }) as T;
  });
  const loaded = await client.read(file);
  expect(loaded.presentationData).toBe(bytes.toString('base64'));
  const saved = await client.savePresentation!({ ...file, revision: initial.revision,
    presentationData: loaded.presentationData! });
  expect(saved.revision).toBe(loaded.revision);
  expect(blocks.map(block => block.offset)).toEqual([0, first.length]);
  expect(blocks[0].token).toBe(blocks[1].token);
  expect(Buffer.concat(blocks.map(block => Buffer.from(block.data, 'base64'))).equals(bytes)).toBe(true);
  replaced = true;
  await expect(client.read(file)).rejects.toThrow('thisFileChangedElsewhere');
});

it('cancels incomplete writes and rejects mismatched packages, extensions and acknowledgments', async () => {
  const blocks: ProjectFileUpload[] = [];
  const client = createProjectBrowserClient(async <T,>(request: ProjectBrowserRequest): Promise<T> => {
    if (request.operation === 'projectFileRead') return { ...initial, presentationPackage: true,
      workbookPackage: true, data: initial.presentationData } as T;
    if (request.operation !== 'projectFileWrite' || !('upload' in request)) throw new Error('Expected upload');
    blocks.push(request.upload);
    if (request.upload.offset > 0) throw new Error('Disconnected');
    return initial as T;
  });
  const save = (changes: object = {}) => client.savePresentation!({
    ...file, revision: initial.revision, presentationData: encoded(2), ...changes,
  });
  await expect(client.read(file)).rejects.toThrow();
  for (const invalid of [{ path: 'legacy.ppt' }, { path: 'sheet.xlsx' }, { revision: 'bad' },
    { presentationData: 'AAAA' }]) await expect(save(invalid)).rejects.toThrow();
  expect(blocks).toHaveLength(0);
  const bytes = Buffer.concat([data(2), Buffer.alloc(PROJECT_FILE_CHUNK_BYTES)]);
  await expect(save({ presentationData: bytes.toString('base64') })).rejects.toThrow('Disconnected');
  expect(blocks).toHaveLength(3);
  expect(blocks.at(-1)).toMatchObject({ cancel: true, token: blocks[0].token, presentation: true, data: '' });
  await expect(save()).rejects.toThrow('unableToSave');
});

it('keeps old hosts, read-only decks and legacy PPT documents copy-only', async () => {
  for (const source of [{ ...initial, readOnly: true }, { ...initial, path: '/project/legacy.PPT' },
    { ...initial, kind: 'binary' as const, presentationData: undefined }]) {
    const client = services(source);
    const store = new ProjectDocuments(client, file.cwd);
    await store.open(source.path);
    const session = store.presentation(source.path)!;
    const frame = view();
    expect(session.attach(frame)).toBe(true);
    expect(session.current.copyOnly).toBe(true);
    session.changed(frame, true);
    expect(await session.saveFrom(frame, data(2))).toBe(false);
    expect(await session.saveFrom(frame, data(2), async () => false)).toBe(false);
    expect(isDirty(store.get(source.path)!)).toBe(true);
    expect(await session.saveFrom(frame, data(2), async () => true)).toBe(true);
    expect(isDirty(store.get(source.path)!)).toBe(false);
    expect(client.savePresentation).not.toHaveBeenCalled();
    expect(client.save).not.toHaveBeenCalled();
  }
});

it('retains later edits while a save is in flight and protects the next save against the new revision', async () => {
  const client = services();
  let finish!: (document: ProjectDocument) => void;
  client.savePresentation = vi.fn(() => new Promise<ProjectDocument>(resolve => { finish = resolve; }));
  const store = new ProjectDocuments(client, file.cwd);
  await store.open(file.path);
  const session = store.presentation(file.path)!;
  const frame = view();
  session.attach(frame);
  session.changed(frame, true);
  const saving = session.saveFrom(frame, data(2));
  expect(client.savePresentation).toHaveBeenCalledWith({
    ...file, revision: initial.revision, presentationData: encoded(2),
  });
  expect(await store.save(file.path)).toBe(false);
  session.changed(frame, true);
  finish(metadata(data(2)));
  await saving;
  expect(store.get(file.path)?.document?.revision).toBe(hash(data(2)));
  expect(isDirty(store.get(file.path)!)).toBe(true);
  const later = session.saveFrom(frame, data(3));
  expect(client.savePresentation).toHaveBeenLastCalledWith({
    ...file, revision: hash(data(2)), presentationData: encoded(3),
  });
  finish(metadata(data(3)));
  expect(await later).toBe(true);
  expect(isDirty(store.get(file.path)!)).toBe(false);
});

it('isolates other panes and stale writers and restores an inactive draft after committing live text', async () => {
  const client = services();
  const store = new ProjectDocuments(client, file.cwd);
  await store.open(file.path);
  const session = store.presentation(file.path)!;
  const frame = view();
  const other = view();
  expect(session.attach(frame)).toBe(true);
  expect(session.attach(other)).toBe(false);
  expect(await session.saveFrom(other, data(4))).toBe(false);
  session.changed(frame, true);
  frame.getSnapshot = vi.fn().mockImplementationOnce(async () => {
    session.changed(frame, true);
    return snapshot(2);
  }).mockResolvedValue(snapshot(3));
  expect(await Promise.all([store.flushEditors(), store.flushEditors()])).toEqual([true, true]);
  expect(frame.getSnapshot).toHaveBeenCalledTimes(2);
  expect(session.current).toMatchObject({ data: encoded(3), dirty: true, pending: false });
  const recovered = new ProjectDocuments(client, file.cwd, JSON.parse(JSON.stringify(store.getSnapshot())));
  expect(await recovered.save(file.path)).toBe(true);
  expect(client.savePresentation).toHaveBeenCalledWith({
    ...file, revision: initial.revision, presentationData: encoded(3),
  });
  await store.reload(file.path);
  expect(await session.saveFrom(frame, data(4))).toBe(false);
  expect(isDirty(store.get(file.path)!)).toBe(false);
  expect(client.savePresentation).toHaveBeenCalledTimes(1);
});

it('retains unsaved data when the source changed and refuses to replace a copy-only snapshot', async () => {
  const client = services();
  client.savePresentation = vi.fn(async () => {
    throw new Error('client.projectBrowser.thisFileChangedElsewhereCopyYourEditsBeforeReloadingIt');
  });
  const store = new ProjectDocuments(client, file.cwd);
  await store.open(file.path);
  const session = store.presentation(file.path)!;
  const frame = view();
  session.attach(frame);
  session.changed(frame, true);
  expect(await session.saveFrom(frame, data(2))).toBe(false);
  expect(store.get(file.path)?.error).toContain('thisFileChangedElsewhere');
  expect(isDirty(store.get(file.path)!)).toBe(true);
  frame.getSnapshot = async () => ({ ...snapshot(2), keepOriginal: true });
  expect(await session.flush()).toBe(true);
  expect(session.current.copyOnly).toBe(true);
  expect(await session.saveFrom(frame, data(2))).toBe(false);
  expect(client.savePresentation).toHaveBeenCalledTimes(1);
});

it('restricts native I/O to the project and only allows copies and bundled code offline', async () => {
  const client = services();
  const savePresentationCopy = vi.fn(async () => true);
  const body = { ...file, cwd: '/', revision: initial.revision, presentationData: encoded(2) };
  const call = (changes: object, connected = true, action = 'save') => handleBrowserRequest(JSON.stringify({
    type: 'request', id: 1, action, body: { ...body, ...changes },
  }), { client, cwd: file.cwd, connected, officeScript: async format => format, savePresentationCopy });
  expect(await call({})).toHaveProperty('data.revision', hash(data(2)));
  expect(client.savePresentation).toHaveBeenCalledWith({ ...body, cwd: file.cwd });
  for (const invalid of [{ path: '/project/test.ppt' }, { path: '/project/../slides.pptx' },
    { path: '/other/slides.pptx' }, { presentationData: 'AAAA' }, { presentationData: 'UEsDB???' },
    { presentationData: 'UEsDBA==AA==' }, { revision: 3 }, { text: '' },
    { window: { token: '01234567-89ab-cdef-0123-456789abcdef', open: true } }, { workbookData: encoded(2) }]) {
    expect(await call(invalid)).toHaveProperty('error');
  }
  expect(await call({}, false)).toHaveProperty('error');
  expect(await call({ path: '/other/file.pptx' }, true, 'read')).toHaveProperty('error');
  expect(await call({ format: 'presentation' }, false, 'officeScript')).toHaveProperty('data', 'presentation');
  expect(await call({ name: 'legacy.ppt' }, false, 'savePresentationCopy')).toHaveProperty('data', true);
  expect(await call({ name: '../outside.pptx' }, false, 'savePresentationCopy')).toHaveProperty('error');
  expect(savePresentationCopy).toHaveBeenCalledTimes(1);
  expect(client.savePresentation).toHaveBeenCalledTimes(1);
  expect(client.save).not.toHaveBeenCalled();
});

import { expect, it, vi } from 'vitest';
import { isDirty, ProjectDocuments } from '../../../../shared/project-browser/documents';
import { handleBrowserRequest } from '../../../../shared/project-browser/nativeBridge';
import type { ProjectBrowserClient, ProjectDocument } from '../../../../shared/project-browser/protocol';

const file = { cwd: 'C:/work', path: 'C:/work/data.xlsx' };
function document(value: string, revision = 'one'): ProjectDocument {
  return { path: file.path, kind: 'workbook', size: 1000, revision, readOnly: false,
    sheets: [{ name: 'Data', readOnly: false, locked: ['C1:D1'], cells: {
      A1: { value, kind: 'number', readOnly: false }, B1: { value: '2', formula: '1+1', kind: 'number', readOnly: true },
    } }] };
}
const edit = (value: string, address = 'A1') => ({ sheet: 0, address, kind: 'number' as const, value });
const services = (): ProjectBrowserClient => ({ list: vi.fn(), mutate: vi.fn(), save: vi.fn(),
  read: async () => document('10'), saveCells: vi.fn(async () => document('20', 'two')) });

it('shares workbook drafts, protects formulas and preserves edits made while saving', async () => {
  const client = services();
  let finish!: (doc: ProjectDocument) => void;
  client.saveCells = vi.fn(() => new Promise<ProjectDocument>(resolve => { finish = resolve; }));
  const store = new ProjectDocuments(client, file.cwd);
  await store.open(file.path);
  store.editCell(file.path, edit('5', 'D1'));
  store.editCell(file.path, edit('6', 'B1'));
  expect(isDirty(store.get(file.path)!)).toBe(false);
  store.editCell(file.path, edit('20'));
  const save = store.save(file.path);
  expect(await store.save(file.path)).toBe(false);
  store.editCell(file.path, edit('10'));
  finish(document('20', 'two'));
  expect(await save).toBe(true);
  expect(store.get(file.path)?.edits).toEqual([edit('10')]);
  const restored = new ProjectDocuments(client, file.cwd, JSON.parse(JSON.stringify(store.getSnapshot())));
  expect(restored.get(file.path)).toMatchObject({ document: { revision: 'two' }, edits: [edit('10')] });
  expect(client.save).not.toHaveBeenCalled();
});

it('binds native workbook saves to the host project and rejects malformed or disconnected writes', async () => {
  const client = services();
  const send = (body: object, connected = true) => handleBrowserRequest(
    JSON.stringify({ type: 'request', action: 'save', id: 1, body }),
    { client, cwd: file.cwd, connected });
  const body = { ...file, cwd: 'C:/untrusted', revision: 'one', edits: [edit('20')] };
  expect(await send(body)).toHaveProperty('data.revision', 'two');
  expect(client.saveCells).toHaveBeenCalledWith({ ...body, cwd: file.cwd });
  for (const invalid of [{ edits: [] }, { path: 'C:/elsewhere/data.xlsx' },
    { path: 'C:/work/../elsewhere/data.xlsx' }, { edits: [edit('20', '0')] }]) {
    expect(await send({ ...body, ...invalid })).toHaveProperty('error');
  }
  expect(await send(body, false)).toHaveProperty('error');
  expect(client.saveCells).toHaveBeenCalledTimes(1);
  expect(client.save).not.toHaveBeenCalled();
});

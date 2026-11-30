// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useProjectTree } from '../../../../shared/project-browser/useProjectTree';
import type { ProjectBrowserClient } from '../../../../shared/project-browser/protocol';
import type { ProjectFile, ProjectFilesResponse } from '../../../../shared/remote-chat/projectFiles';

const folder = (path: string): ProjectFile => ({ path, name: path.split('/').at(-1)!, directory: true });
const file = (path: string): ProjectFile => ({ ...folder(path), directory: false });
const src = folder('/project/src');
const nested = folder('/project/src/nested');
const docs = folder('/project/docs');
let root: Root;
let client: ProjectBrowserClient;
let tree: ReturnType<typeof useProjectTree>;
let entries: Record<string, ProjectFile[]>;

function Fixture({ cwd = '/project' }: { cwd?: string }) {
  tree = useProjectTree(client, cwd, true);
  return null;
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  entries = { '': [src, docs], [src.path]: [nested],
    [nested.path]: [file(`${nested.path}/old.ts`)], [docs.path]: [file(`${docs.path}/old.md`)] };
  client = { list: vi.fn(async (cwd, directory = '') => ({
    directory: directory || cwd, parent: directory ? cwd : null, entries: entries[directory] ?? [], truncated: false,
  })), read: vi.fn(), save: vi.fn(), mutate: vi.fn() };
  root = createRoot(document.createElement('div'));
  await act(async () => root.render(<Fixture />));
});

afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); });

async function expandNested() {
  await act(async () => tree.toggle(src));
  await act(async () => tree.toggle(nested));
}

it('refreshes root and nested expanded directories while keeping collapsed folders closed', async () => {
  await expandNested();
  await act(async () => tree.toggle(docs));
  act(() => tree.toggle(docs));
  entries[''] = [src, docs, file('/project/new.txt')];
  entries[nested.path] = [file(`${nested.path}/new.ts`)];
  entries[docs.path] = [file(`${docs.path}/new.md`)];
  vi.mocked(client.list).mockClear();

  await act(async () => tree.refresh());

  expect(tree.expanded).toEqual(new Set([src.path, nested.path]));
  expect(tree.rows.map(row => row.entry.name)).toEqual(['src', 'nested', 'new.ts', 'docs', 'new.txt']);
  expect(client.list).toHaveBeenCalledTimes(3);
  expect(tree.directories[docs.path]).toBeUndefined();
  await act(async () => tree.toggle(docs));
  expect(tree.rows.map(row => row.entry.name)).toContain('new.md');
});

it('keeps visible rows while refreshing and ignores a superseded directory response', async () => {
  await expandNested();
  const before = tree.rows;
  const list = client.list;
  let finish!: (response: ProjectFilesResponse) => void;
  client.list = vi.fn<ProjectBrowserClient['list']>((cwd, directory) => directory === nested.path
    ? new Promise<ProjectFilesResponse>(resolve => { finish = resolve; }) : list(cwd, directory));
  let first!: Promise<void>;
  act(() => { first = tree.refresh(); });
  expect(tree.rows).toEqual(before);
  expect(tree.expanded).toEqual(new Set([src.path, nested.path]));

  client.list = list;
  entries[nested.path] = [file(`${nested.path}/new.ts`)];
  await act(async () => tree.refresh());
  await act(async () => {
    finish({ directory: nested.path, parent: src.path, entries: [file(`${nested.path}/stale.ts`)], truncated: false });
    await first;
  });
  expect(tree.rows.map(row => row.entry.name)).toContain('new.ts');
  expect(tree.rows.map(row => row.entry.name)).not.toContain('stale.ts');
});

it('does not reopen a directory collapsed while refresh is pending', async () => {
  await expandNested();
  let finish!: (response: ProjectFilesResponse) => void;
  vi.mocked(client.list).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  let refresh!: Promise<void>;
  act(() => { refresh = tree.refresh(); });
  act(() => tree.toggle(src));
  await act(async () => {
    finish({ directory: '/project', parent: null, entries: [src, docs], truncated: false });
    await refresh;
  });
  expect(tree.expanded.has(src.path)).toBe(false);
  expect(tree.rows.map(row => row.entry.name)).toEqual(['src', 'docs']);
});

it('removes deleted entries and resets expansion when switching projects', async () => {
  await expandNested();
  entries[src.path] = [];
  await act(async () => tree.refresh());
  expect(tree.rows.map(row => row.entry.name)).toEqual(['src', 'docs']);

  vi.mocked(client.list).mockClear();
  await act(async () => root.render(<Fixture cwd="/other" />));
  expect(tree.expanded.size).toBe(0);
  expect(client.list).toHaveBeenCalledExactlyOnceWith('/other', '');
  expect(tree.directories[src.path]).toBeUndefined();
});

// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useProjectPages, type ProjectPages } from '../../../../shared/chat/directory/useProjectPages';
import type { ProjectEntry, ProjectPage } from '../../../../shared/chat/directory/projects';
import { ProjectPreview } from '../../../../shared/chat/directory/ProjectPreview';
import { sectionId } from '../../../../shared/chat/directory/projects';

const context = vi.hoisted(() => vi.fn());
vi.mock('../../../../shared/cli-gui/context', () => ({ useCliGui: context }));
const key = 'project:/mixed';
const load = vi.fn<(page: ProjectPage) => Promise<boolean | void>>();
const item = (loaded = 0, count = 40, id = key): ProjectEntry =>
  ({ key: id, kind: 'project', label: '', updatedAt: 10, loaded, count });
let parent: HTMLDivElement;
let root: Root;
let pages: ProjectPages;
function Harness({ projects, compact, relay, archived = false }: {
  projects: ProjectEntry[]; compact?: boolean; relay?: boolean; archived?: boolean;
}) {
  pages = useProjectPages({ ready: true, archived, projects, compact, relay, load });
  return <ProjectPreview pages={pages} id={key} />;
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  context.mockReset();
  load.mockReset().mockResolvedValue(undefined);
  parent = document.createElement('div');
  root = createRoot(parent);
});
afterEach(() => { act(() => root.unmount()); vi.unstubAllGlobals(); });

it('combines Windows aliases from an older host but requests each original key for unloaded pages', async () => {
  const normal = 'project:F:\\projects\\remoteai';
  const extended = 'project:\\\\?\\F:\\projects\\remoteai';
  const id = sectionId(normal);
  const entries = [item(3, 16, normal), item(2, 18, extended)];
  act(() => root.render(<Harness projects={entries} />));
  expect(pages.entries.size).toBe(1);
  expect(pages.entries.get(id)).toMatchObject({ count: 34, loaded: 5 });
  await act(async () => pages.more(id));
  expect(load.mock.calls).toEqual([[{ keys: [normal], limit: 15 }], [{ keys: [extended], limit: 15 }]]);
  load.mockClear();
  act(() => root.render(<Harness projects={[item(16, 16, normal), item(17, 18, extended)]} />));
  await act(async () => pages.more(id));
  expect(load.mock.calls).toEqual([[{ keys: [extended], limit: 30 }]]);
});

it('continues past the preview when a phone splits a page between four historical spellings', async () => {
  const keys = ['F:\\projects\\app', '\\\\?\\F:\\projects\\app', 'f:/projects/app/', 'F:/projects/app']
    .map(path => 'project:' + path);
  act(() => root.render(<Harness projects={keys.map(id => item(5, 12, id))} compact />));
  await act(async () => pages.more(sectionId(keys[0])));
  expect(load.mock.calls).toEqual(keys.map(key => [{ keys: [key], limit: 4 }]));
});

it('exposes a retry on a failed small preview and never loops or requests the same preview twice', async () => {
  load.mockRejectedValueOnce(new Error('offline'));
  act(() => root.render(<Harness projects={[item(0, 3)]} />));
  await act(async () => {
    pages.preview([key]);
    pages.preview([key]);
  });
  expect(parent.querySelector('button')).toBeTruthy();
  await act(async () => pages.preview([key]));
  expect(load).toHaveBeenCalledTimes(1);
  await act(async () => parent.querySelector('button')!.click());
  expect(load).toHaveBeenCalledTimes(2);
  expect(pages.failed.has(key)).toBe(false);
  act(() => root.render(<Harness projects={[item(3, 3)]} />));
  expect(parent.innerHTML).toBe('');
  await act(async () => pages.preview([key]));
  expect(load).toHaveBeenCalledTimes(2);
});

it('loads an older project again when a replacement index drops its previously completed preview', async () => {
  act(() => root.render(<Harness projects={[item()]} />));
  await act(async () => pages.preview([key]));
  act(() => root.render(<Harness projects={[item(5)]} />));
  await act(async () => pages.preview([key]));
  expect(load).toHaveBeenCalledOnce();
  act(() => root.render(<Harness projects={[item()]} />));
  await act(async () => pages.preview([key]));
  expect(load).toHaveBeenCalledTimes(2);
});

it('maps a custom group to its membership key and resets preview coverage on scope change', async () => {
  act(() => root.render(<Harness projects={[item(0, 10, 'members:g')]} />));
  await act(async () => pages.preview(['group:g']));
  expect(load).toHaveBeenCalledWith({ keys: ['members:g'], limit: 5 });
  act(() => root.render(<Harness archived projects={[item(0, 10, 'members:g')]} />));
  await act(async () => pages.preview(['group:g']));
  expect(load).toHaveBeenCalledTimes(2);
});

it('only expands again from memory and serializes concurrent user requests', async () => {
  let release!: () => void;
  load.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
  act(() => root.render(<Harness projects={[item(5)]} />));
  await act(async () => { pages.expand(key); pages.expand(key); });
  expect(load).toHaveBeenCalledTimes(1);
  expect(load).toHaveBeenCalledWith({ keys: [key], limit: 30 });
  expect(pages.busy.has(key)).toBe(true);
  await act(async () => { release(); });
  act(() => root.render(<Harness projects={[item(35)]} />));
  await act(async () => pages.expand(key));
  expect(load).toHaveBeenCalledTimes(1);
  await act(async () => pages.more(key));
  expect(load).toHaveBeenCalledTimes(2);
});

it('retries the remainder of a partial batch once its first project fills the wire budget', async () => {
  const other = 'project:/second';
  act(() => root.render(<Harness projects={[item(), item(0, 5, other)]} />));
  await act(async () => pages.preview([key, other]));
  expect(load).toHaveBeenCalledWith({ keys: [key, other], limit: 5 });
  act(() => root.render(<Harness projects={[item(5), item(0, 5, other)]} />));
  await act(async () => pages.preview([other]));
  expect(load).toHaveBeenLastCalledWith({ keys: [other], limit: 5 });
  await act(async () => pages.preview([other]));
  expect(load).toHaveBeenCalledTimes(2);
});

it.each([[false, false, 3, 10], [true, false, 2, 6], [true, true, 1, 6]] as const)(
  'limits mixed-provider paging on compact=%s relay=%s', async (compact, relay, parallel, limit) => {
    let active = 0, peak = 0;
    const request = async (page: ProjectPage) => {
      expect(page).toEqual({ keys: [key], limit });
      active++;
      peak = Math.max(peak, active);
      await Promise.resolve();
      active--;
    };
    load.mockImplementation(request);
    const loadProjects = vi.fn((_engine: string, page: ProjectPage) => request(page));
    context.mockReturnValue({ controller: { loadProjects },
      state: { archived: false, projects: { claude: [item(5)], gemini: [item(5)] } } });
    act(() => root.render(<Harness projects={[item(5)]} compact={compact} relay={relay} />));
    expect(pages.entries.get(key)).toMatchObject({ count: 120, loaded: 15 });
    await act(async () => pages.more(key));
    expect(peak).toBe(parallel);
    expect(load).toHaveBeenCalledTimes(1);
    expect(loadProjects.mock.calls.map(call => call[0])).toEqual(['claude', 'gemini']);
    expect(pages.failed.size).toBe(0);
  });

// @vitest-environment jsdom
import { randomUUID } from 'node:crypto';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RetainedView } from '../../../../../shared/RetainedView';
import type { LibraryAction } from '../../../../../shared/library/actions';
import { folderPreferences } from '../../../../../shared/library/preferences';
import { setInterfaceLanguage } from '../../../../../shared/localization/interfaceLanguage';
import { PresentationLibrary } from '../../../../../shared/presentation/library';
import type { PresentationStore } from '../../../../../shared/presentation/store';
import { usePresentations } from '../../../../../shared/presentation/usePresentations';

type Options = Parameters<typeof usePresentations>[1];
const bytes = new Uint8Array([80, 75, 3, 4, 1]);
const incoming = { name: 'Imported.pptx', bytes };
const deck = (name: string) => ({ id: randomUUID(), version: 1, updated: 100, name, size: bytes.length });
const first = deck('Launch.pptx');
const second = deck('Agenda.pptx');
const legacy = deck('Legacy.ppt');
let root: ReturnType<typeof createRoot>;
let view: ReturnType<typeof usePresentations>;

function Probe({ library, options }: { library: PresentationLibrary; options: Options }) {
  view = usePresentations(library, options);
  return null;
}

function setup() {
  const entries = [first, second, legacy];
  const list = vi.fn<PresentationStore['list']>().mockResolvedValue(entries);
  const read = vi.fn<PresentationStore['read']>(async id => {
    const info = entries.find(row => row.id === id);
    return info && { info, bytes };
  });
  const write = vi.fn<PresentationStore['write']>().mockResolvedValue(true);
  const removeBatch = vi.fn<PresentationStore['removeBatch']>().mockResolvedValue(true);
  const library = new PresentationLibrary({
    scope: 'alice', preferences: folderPreferences('presentations'), randomId: randomUUID,
    store: { list, read, write, removeBatch },
  });
  const options = {
    onBack: vi.fn(), guard: vi.fn<(proceed: () => void) => void>(), dirty: true,
    exportCurrent: vi.fn(), saveCopy: vi.fn<Options['saveCopy']>().mockResolvedValue(true),
    pick: vi.fn<Options['pick']>(),
  };
  const render = (active = true, target = library) => act(async () => root.render(
    <RetainedView active={active}><Probe library={target} options={options} /></RetainedView>));
  const proceed = () => act(async () => options.guard.mock.calls.at(-1)![0]());
  const open = () => act(async () => { await library.open(first.id); });
  return { library, render, open, list, write, read, removeBatch, proceed, ...options };
}

function row(id: string) {
  return view.list.tree.entries.find(item => item.id === id)!;
}

function action(id: string, key: LibraryAction['key']) {
  return view.list.actions(row(id)).find(item => item.key === key)!;
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.createElement('div'));
  setInterfaceLanguage('zh');
});

afterEach(async () => {
  await act(async () => root.unmount());
  setInterfaceLanguage('zh');
  vi.unstubAllGlobals();
});

it('protects navigation and closing a selected editor without prompting on reselection', async () => {
  const { render, open, guard, read, write, proceed, onBack } = setup();
  await render();
  await open();
  await act(async () => view.list.tree.select(row(first.id)));
  expect(guard).not.toHaveBeenCalled();
  await act(async () => view.list.tree.create());
  expect(guard).toHaveBeenCalledOnce();
  expect(write).not.toHaveBeenCalled();
  await act(async () => view.list.tree.select(row(second.id)));
  expect(read).toHaveBeenCalledOnce();
  expect(view.list.selected).toBe(first.id);
  await proceed();
  expect(view.list.selected).toBe(second.id);
  await act(async () => view.back());
  expect(view.list.selected).toBe(second.id);
  await proceed();
  expect(view.list.selected).toBeUndefined();
  expect(onBack).not.toHaveBeenCalled();
  await open();
  await act(async () => view.list.back());
  expect(onBack).not.toHaveBeenCalled();
  await proceed();
  expect(onBack).toHaveBeenCalledOnce();
  expect(view.current).toBeUndefined();
});

it.each(['hide', 'resume', 'switch file', 'replace library'])(
  'does not apply an old save-and-exit continuation after %s', async scenario => {
    const { render, open, library, onBack, proceed } = setup();
    await render();
    await open();
    await act(async () => view.list.back());
    if (scenario === 'hide' || scenario === 'resume') await render(false);
    if (scenario === 'resume') await render();
    if (scenario === 'switch file') await act(async () => { await library.open(second.id); });
    if (scenario === 'replace library') await render(true, setup().library);
    const previous = library.current;
    await proceed();
    expect(onBack).not.toHaveBeenCalled();
    expect(library.current).toBe(previous);
  },
);

it('rejects a deferred exit while another operation is running', async () => {
  const { render, open, library, onBack, guard } = setup();
  await render();
  await open();
  await act(async () => view.list.back());
  await act(async () => {
    const pending = library.read(second.id);
    guard.mock.calls[0][0]();
    await pending;
  });
  expect(onBack).not.toHaveBeenCalled();
  expect(view.list.selected).toBe(first.id);
});

it('guards deletes of the current file and its ancestors, then confirms the post-save folder contents', async () => {
  const { library, render, open, guard, removeBatch, proceed } = setup();
  const parent = library.folders.create('Presentations')!;
  const child = library.folders.create('Final', parent)!;
  await render();
  await act(async () => { library.move({ id: first.id, kind: 'file' }, child); });
  await open();
  await act(async () => action(second.id, 'delete').run());
  expect(guard).not.toHaveBeenCalled();
  expect(view.list.dialog?.message).toContain(second.name);
  await act(async () => view.back());
  expect(view.list.selected).toBe(first.id);
  await act(async () => action(first.id, 'delete').run());
  expect(guard).toHaveBeenCalledOnce();
  expect(view.list.dialog).toBeUndefined();
  await act(async () => action(parent, 'delete').run());
  expect(guard).toHaveBeenCalledTimes(2);
  expect(view.list.dialog).toBeUndefined();
  await act(async () => { await library.save(bytes); });
  await proceed();
  expect(view.list.dialog?.deleting).toBe(true);
  expect(removeBatch).not.toHaveBeenCalled();
  await act(async () => view.list.dialog!.confirm());
  expect(removeBatch).toHaveBeenCalledWith([expect.objectContaining({ id: first.id, version: 2 })]);
  expect(view.current).toBeUndefined();
  expect(row(second.id)).toBeDefined();
});

it('rejects a folder delete if the active document was moved into the branch after confirmation opened', async () => {
  const { library, render, open, guard, removeBatch } = setup();
  const archive = library.folders.create('Archive')!;
  library.folders.place([second.id], archive);
  await render();
  await open();
  await act(async () => action(archive, 'delete').run());
  expect(guard).not.toHaveBeenCalled();
  expect(view.list.dialog?.deleting).toBe(true);
  await act(async () => library.folders.place([first.id], archive));
  await act(async () => view.list.dialog!.confirm());
  expect(removeBatch).not.toHaveBeenCalled();
  expect(library.issue).toBe('folderChanged');
  expect(view.list.selected).toBe(first.id);
  expect(row(archive)).toBeDefined();
});

it('drops a pending delete request and any open confirmation when the view is hidden', async () => {
  const { render, open, proceed } = setup();
  await render();
  await open();
  await act(async () => action(second.id, 'delete').run());
  expect(view.list.dialog?.deleting).toBe(true);
  await render(false);
  await render();
  expect(view.list.dialog).toBeUndefined();
  await act(async () => action(first.id, 'delete').run());
  await render(false);
  await render();
  await proceed();
  expect(view.list.dialog).toBeUndefined();
});

it('only prompts for successful picks in the active view and retains the destination folder', async () => {
  const { library, render, open, pick, guard, write, proceed } = setup();
  const folder = library.folders.create('New')!;
  await render();
  await open();
  const upload = () => act(async () => view.list.importFile!.run(folder));
  let finish!: (file: typeof incoming) => void;
  pick.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await upload();
  expect(view.list.busy).toBe(true);
  await render(false);
  await render();
  await act(async () => finish(incoming));
  pick.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('client.presentations.tooLarge'));
  await upload();
  await upload();
  expect(view.message).toContain('64 MiB');
  expect(guard).not.toHaveBeenCalled();
  expect(view.list.busy).toBe(false);
  pick.mockResolvedValueOnce(incoming);
  await upload();
  expect(guard).toHaveBeenCalledOnce();
  expect(write).not.toHaveBeenCalled();
  await proceed();
  expect(view.current?.info.name).toBe(incoming.name);
  expect(library.folders.index.parents.get(view.list.selected!)).toBe(folder);
  expect(view.message).toBe('');
});

it('does not start a late download when a previous visit finishes reading a file', async () => {
  const { render, read, saveCopy } = setup();
  let finish!: () => void;
  read.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve({ info: second, bytes }); }));
  await render();
  await act(async () => action(second.id, 'export').run());
  await render(false);
  await render();
  await act(async () => finish());
  expect(saveCopy).not.toHaveBeenCalled();
  expect(view.list.busy).toBe(false);
});

it('exports live edits from the selected editor and reads saved packages without switching files', async () => {
  const { render, open, exportCurrent, saveCopy, read } = setup();
  await render();
  await open();
  await act(async () => action(first.id, 'export').run());
  expect(exportCurrent).toHaveBeenCalledOnce();
  expect(read).toHaveBeenCalledOnce();
  expect(saveCopy).not.toHaveBeenCalled();
  expect(action(legacy.id, 'export')).toBeUndefined();
  await act(async () => action(second.id, 'export').run());
  expect(saveCopy).toHaveBeenCalledWith(second.name, bytes);
  expect(view.list.selected).toBe(first.id);
  saveCopy.mockRejectedValueOnce(new Error('offline'));
  await act(async () => action(second.id, 'export').run());
  expect(view.message).toContain('未能导出');
  expect(view.list.busy).toBe(false);
});

it('retries list startup and keeps the original rename target when another window updates it', async () => {
  const { list, render, open, write, library } = setup();
  list.mockRejectedValueOnce(new Error('unavailable'));
  await render();
  expect(view.list.loadingFailed).toBe(true);
  expect(view.dismiss).toBeUndefined();
  await act(async () => view.retry!());
  expect(view.list.loaded).toBe(true);
  expect(view.dismiss).toBeTypeOf('function');
  await open();
  await act(async () => action(first.id, 'rename').run());
  await act(async () => view.list.dialog!.change(' Launch '));
  expect(view.list.dialog?.disabled).toBe(true);
  await act(async () => view.list.dialog!.change('Schedule'));
  expect(view.list.dialog?.disabled).toBe(false);
  list.mockResolvedValue([{ ...first, name: 'Concurrent.pptx', version: 2 }]);
  await act(async () => { await library.refresh(); });
  expect(view.list.dialog?.value).toBe('Schedule');
  await act(async () => setInterfaceLanguage('en'));
  expect(view.list.searchLabel).toBe('Search presentations');
  expect(row(first.id)).toMatchObject({ title: 'Concurrent.pptx', status: 'Unsaved' });
  write.mockResolvedValueOnce(false);
  await act(async () => view.list.dialog!.confirm());
  expect(write).toHaveBeenCalledWith(expect.objectContaining({ id: first.id, version: 2 }), undefined);
  expect(view.message).toContain('another window');
  expect(view.current?.info).toEqual(first);
});

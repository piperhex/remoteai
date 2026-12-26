// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FileEnvironmentContext, type FileEnvironment } from '../../../../../../shared/conversation/fileEnvironment';
import { useWebsiteTabs } from '../../../../../../shared/file-preview/workspace/useWebsiteTabs';
import { placeBrowser } from '../../../../../../shared/file-preview/workspace/nativeBrowserPlacement';
import { invoke } from '@tauri-apps/api/core';
import { browserFileAddress } from '../../../../../../shared/file-preview/resourceAddress';

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => false, invoke: vi.fn() }));
let tabs: ReturnType<typeof useWebsiteTabs>;
let root: Root;
let host: HTMLDivElement;
const resolves = new Map<string, (value: string) => void>();
const environment: FileEnvironment = {
  remote: true, image: () => null,
  previews: { open: async () => null, close: async () => {} },
  actions: { applications: async () => [], perform: async target => ({ path: target.path, saved: false }) },
  resolveWebsite: url => new Promise(resolve => resolves.set(url, resolve)),
};
function State() { tabs = useWebsiteTabs(); return null; }
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div'); root = createRoot(host);
  await act(async () => root.render(<FileEnvironmentContext.Provider value={environment}>
    <State />
  </FileEnvironmentContext.Provider>));
});
afterEach(async () => { await act(async () => root.unmount()); resolves.clear(); vi.resetAllMocks(); vi.unstubAllGlobals(); });

it('preserves click order and the selected tab when remote addresses finish in reverse order', async () => {
  await act(async () => { tabs.open('https://one.test'); tabs.open('https://two.test'); });
  const [first, second] = tabs.tabs.map(tab => tab.id);
  expect(tabs.activeId).toBe(second);
  await act(async () => resolves.get('https://two.test')!('https://resolved.test/two'));
  await act(async () => resolves.get('https://one.test')!('https://resolved.test/one'));
  expect(tabs.tabs.map(tab => tab.url)).toEqual(['https://resolved.test/one', 'https://resolved.test/two']);
  expect(tabs.activeId).toBe(second);
  await act(async () => tabs.open('https://one.test'));
  expect(tabs.tabs).toHaveLength(2); expect(tabs.activeId).toBe(first);
});

it('keeps a pasted file on the viewing computer when an earlier remote navigation finishes', async () => {
  await act(async () => tabs.open('https://pending.test'));
  const id = tabs.activeId;
  const file = browserFileAddress('file:///C:/Downloads/report.html')!;
  await act(async () => tabs.onOpenFile(id, file));
  await act(async () => resolves.get('https://pending.test')!('https://pending.test'));
  expect(tabs.tabs[0]).toMatchObject({ id, url: file.url.href, title: file.name, history: [file.url.href] });
  await act(async () => tabs.onPageNavigate(id, 'file:///other.html'));
  expect(tabs.tabs[0].url).toBe(file.url.href);
  expect([...resolves.keys()]).toEqual(['https://pending.test']);
});

it('opens a viewer-local file separately from a conversation-controlled tab', async () => {
  const owner = { native: false, request: vi.fn(), subscribe: async () => () => {} };
  const managed = { id: 'tab', threadId: 'thread', url: 'https://example.test', title: 'Example' };
  await act(async () => tabs.adopt(managed, owner));
  const file = browserFileAddress('file:///C:/Downloads/report.html')!;
  await act(async () => tabs.onOpenFile(managed.id, file));
  expect(tabs.tabs.map(tab => tab.url)).toEqual([managed.url, file.url.href]);
  expect(tabs.activeId).toBe(tabs.tabs[1].id);
  expect(tabs.tabs[1].automationThread).toBeUndefined();
  expect(owner.request).not.toHaveBeenCalled();
});

it('does not restore closed tabs or previous conversations when a pending address resolves', async () => {
  await act(async () => tabs.open('https://one.test'));
  await act(async () => tabs.onCloseTab(tabs.tabs[0].id));
  await act(async () => resolves.get('https://one.test')!('https://resolved.test/one'));
  expect(tabs.tabs).toEqual([]);
  await act(async () => tabs.open('https://two.test'));
  await act(async () => tabs.reset());
  await act(async () => resolves.get('https://two.test')!('https://resolved.test/two'));
  expect(tabs.tabs).toEqual([]); expect(tabs.activeId).toBe('');
});

it('keeps resource sessions through tab switches, reuses their tabs and releases each exactly once', async () => {
  const first = { key: 'first', title: 'first.html', url: 'file:///first.html', render: () => null, release: vi.fn() };
  const second = { key: 'second', title: 'second.pdf', url: 'file:///second.pdf', render: () => null, release: vi.fn() };
  await act(async () => { tabs.openResource(first); tabs.openResource(second); });
  const firstId = tabs.tabs[0].id;
  await act(async () => tabs.selectResource('first'));
  await act(async () => tabs.openResource(first));
  expect(tabs.activeId).toBe(firstId);
  expect(first.release).not.toHaveBeenCalled(); expect(second.release).not.toHaveBeenCalled();
  const duplicate = { ...first, release: vi.fn() };
  await act(async () => tabs.openResource(duplicate));
  expect(tabs.tabs).toHaveLength(2); expect(duplicate.release).toHaveBeenCalledOnce();
  await act(async () => tabs.onCloseTab(firstId));
  expect(first.release).toHaveBeenCalledOnce(); expect(second.release).not.toHaveBeenCalled();
  await act(async () => tabs.reset());
  expect(first.release).toHaveBeenCalledOnce(); expect(second.release).toHaveBeenCalledOnce();
});

it('can return from a website to a file resource without resolving a local file as a remote URL', async () => {
  await act(async () => tabs.openResource({ key: 'file', title: 'demo.html', url: 'file:///demo.html', render: () => null }));
  const id = tabs.activeId;
  await act(async () => tabs.onNavigate(id, 'https://example.test'));
  await act(async () => resolves.get('https://example.test')!('https://example.test'));
  expect(tabs.tabs[0].url).toBe('https://example.test');
  await act(async () => tabs.onAction(id, 'back'));
  expect(tabs.tabs[0].url).toBe('file:///demo.html');
  expect(tabs.tabs[0].title).toBe('demo.html');
  await act(async () => tabs.onNavigate(id, 'https://pending.test'));
  await act(async () => tabs.selectResource('file'));
  await act(async () => resolves.get('https://pending.test')!('https://pending.test'));
  expect(tabs.tabs[0].url).toBe('file:///demo.html');
});

it('records registered file pages in the same tab and truncates forward history after a new image', async () => {
  const document = { key: 'document', title: 'page.html', url: 'file:///page.html', render: () => null };
  const image = { key: 'image', title: 'first.png', url: 'file:///first.png', render: () => null };
  const second = { key: 'second', title: 'second.png', url: 'file:///second.png', render: () => null };
  const pages = new Map([image, second].map(page => [page.url, page]));
  await act(async () => tabs.openResource({ ...document, page: url => pages.get(url) }));
  const id = tabs.activeId;
  await act(async () => tabs.onPageNavigate(id, image.url));
  expect(tabs.tabs).toHaveLength(1);
  expect(tabs.tabs[0]).toMatchObject({ url: image.url, title: image.title, historyIndex: 1 });
  await act(async () => tabs.onAction(id, 'back'));
  expect(tabs.tabs[0]).toMatchObject({ url: document.url, title: document.title, historyIndex: 0 });
  await act(async () => tabs.onAction(id, 'forward'));
  expect(tabs.tabs[0]).toMatchObject({ url: image.url, title: image.title });
  await act(async () => tabs.onAction(id, 'back'));
  await act(async () => tabs.onPageNavigate(id, second.url));
  await act(async () => tabs.onAction(id, 'forward'));
  expect(tabs.tabs[0]).toMatchObject({ url: second.url, history: [document.url, second.url], historyIndex: 1 });
  await act(async () => tabs.onPageNavigate(id, 'file:///unregistered-secret.png'));
  expect(tabs.tabs[0].url).toBe(second.url);
  expect(resolves.size).toBe(0);
});

it('closes batches atomically, releases resources once and cancels pending navigation', async () => {
  const release = vi.fn();
  await act(async () => {
    tabs.open('https://one.test');
    tabs.openResource({ key: 'file', title: 'file.html', url: 'file:///file.html', render: () => null, release });
    tabs.open('https://two.test');
  });
  const [first, file, last] = tabs.tabs.map(tab => tab.id);
  await act(async () => tabs.onAction(file, 'reload'));
  await act(async () => tabs.onCloseTabs([file, last, file]));
  expect(tabs.tabs.map(tab => tab.id)).toEqual([first]); expect(tabs.activeId).toBe(first);
  expect(tabs.commands).toEqual({}); expect(release).toHaveBeenCalledOnce();
  await act(async () => resolves.get('https://two.test')!('https://resolved.test/two'));
  expect(tabs.tabs.map(tab => tab.id)).toEqual([first]);
  await act(async () => tabs.onCloseTabs([first]));
  expect(tabs.tabs).toEqual([]); expect(tabs.activeId).toBe('');
  await act(async () => tabs.open('https://two.test'));
  expect(tabs.tabs).toHaveLength(1); expect(tabs.activeId).toBe(tabs.tabs[0].id);
  await act(async () => tabs.reset());
  expect(release).toHaveBeenCalledOnce();
});

it('keeps edited attachments open until discard is approved for reload, navigation and batch close', async () => {
  let approve!: () => void;
  const beforeDiscard = vi.fn((action: () => void) => { approve = action; });
  const first = { key: 'deck', title: 'deck.pptx', url: 'file:///deck.pptx', render: () => null,
    beforeDiscard, release: vi.fn() };
  const second = { key: 'other', title: 'other.png', url: 'file:///other.png', render: () => null, release: vi.fn() };
  await act(async () => { tabs.openResource(first); tabs.openResource(second); });
  const ids = tabs.tabs.map(tab => tab.id);
  await act(async () => tabs.onAction(ids[0], 'reload'));
  expect(tabs.commands[ids[0]]).toBeUndefined();
  await act(async () => tabs.onNavigate(ids[0], 'https://example.test'));
  expect(resolves.size).toBe(0);
  const after = vi.fn();
  await act(async () => tabs.onCloseTabs(ids, after));
  expect(beforeDiscard).toHaveBeenCalledTimes(3);
  expect(tabs.tabs).toHaveLength(2);
  expect(after).not.toHaveBeenCalled();
  await act(async () => approve());
  expect(tabs.tabs).toEqual([]);
  expect(first.release).toHaveBeenCalledOnce(); expect(second.release).toHaveBeenCalledOnce();
  expect(after).toHaveBeenCalledOnce();
});

it('opens a new attachment tab when the old tab contains an edited local file', async () => {
  const attachment = { key: 'deck', title: 'deck.pptx', url: 'file:///deck.pptx', render: () => null };
  await act(async () => tabs.openResource(attachment));
  const id = tabs.activeId;
  const local = { url: new URL('file:///local.pptx'), name: 'local.pptx', path: '/local.pptx', beforeDiscard: vi.fn() };
  await act(async () => tabs.onOpenFile(id, local));
  await act(async () => tabs.openResource({ ...attachment }));
  const next = tabs.activeId;
  expect(next).not.toBe(id);
  expect(tabs.tabs.map(tab => tab.url)).toEqual([local.url.href, attachment.url]);
  expect(local.beforeDiscard).not.toHaveBeenCalled();
  await act(async () => tabs.openResource({ ...attachment }));
  expect(tabs.activeId).toBe(next);
  expect(tabs.tabs).toHaveLength(2);
});

it('parks a native tab only after its previous placement has completed', async () => {
  let finish!: () => void;
  vi.mocked(invoke).mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
  vi.mocked(invoke).mockResolvedValueOnce(undefined);
  const request = { threadId: 'thread', tabId: 'tab', visible: true, bounds: { x: 0, y: 0, width: 100, height: 100 } };
  const visible = placeBrowser(request);
  const hidden = placeBrowser({ ...request, visible: false });
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
  finish(); await visible; await hidden;
  expect(invoke).toHaveBeenLastCalledWith('codex_gui_browser_place', { request: { ...request, visible: false } });
});

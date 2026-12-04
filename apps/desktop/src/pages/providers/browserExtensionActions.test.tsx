// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { browserEvent, type BrowserClient, type BrowserEvent, type BrowserReply } from '../../../../../shared/browser/automation';
import { BrowserClientContext } from '../../../../../shared/file-preview/workspace/browserClient';
import { useExtensionActions } from '../../../../../shared/browser/extensions/useExtensionActions';
import { useExtensionOptions } from '../../../../../shared/browser/extensions/useExtensionOptions';
import { matchesOptionsPage } from '../../../../../shared/browser/extensions/optionsPage';
import { ExtensionOptionsSurface } from '../../../../../shared/browser/extensions/ExtensionOptionsSurface';
import { marketText } from '../../../../../shared/provider-market/i18n';
import { createBrowserTab, moveTab, navigateTab, openBrowserDataTab, openExtensionOptionsTab }
  from '../../../../../shared/provider-market/browserState';

vi.mock('../../../../../shared/browser/extensions/PanelSurface', () => ({ PanelSurface: () => null }));

const id = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const optionsUrl = `chrome-extension://${id}/options.html`;
const entry = { id, name: 'Test extension', pinned: true, enabled: true, popup: true, optionsUrl };
const catalog = [entry];
const general = optionsUrl + '#general', services = optionsUrl + '#services';
const openOptions = vi.fn(), closeTabs = vi.fn();
const listeners = new Set<(event: BrowserEvent) => void>();
const request = vi.fn<BrowserClient['request']>();
const client: BrowserClient = { native: true, request, subscribe: async fn => {
  listeners.add(fn); return () => { listeners.delete(fn); };
} };
const page = { ...entry, client };
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.clearAllMocks(); request.mockReset();
  root = createRoot(document.createElement('div'));
});
afterEach(async () => { await act(async () => root.unmount()); listeners.clear(); vi.unstubAllGlobals(); });

it('reuses the extension manager for its computer and remembers the last website that opened it', () => {
  const first = createBrowserTab(), second = createBrowserTab();
  const manager = openBrowserDataTab([first, second], 'extensions', first.id, client);
  const reopened = openBrowserDataTab(manager.tabs, 'extensions', second.id, client);
  expect(reopened.activeId).toBe(manager.activeId);
  expect(reopened.tabs).toHaveLength(3);
  expect(reopened.tabs[2].dataPage).toEqual({ kind: 'extensions', client, sourceId: second.id });
  const other = openBrowserDataTab(reopened.tabs, 'extensions', first.id, { ...client });
  expect(other.activeId).not.toBe(manager.activeId);
  expect(other.tabs).toHaveLength(4);
});

it('reuses options on the owning computer, preserves fragments and isolates options history', () => {
  const first = openExtensionOptionsTab([], page, general);
  const second = openExtensionOptionsTab(first.tabs, page, services);
  expect(second.activeId).toBe(first.activeId);
  expect(second.tabs).toHaveLength(1);
  expect(openExtensionOptionsTab(second.tabs, page, optionsUrl).tabs[0].url).toBe(services);
  expect(moveTab(second.tabs[0], -1).url).toBe(general);
  const normal = navigateTab(second.tabs[0], 'https://example.org');
  expect(moveTab(normal, -1).title).toBe(entry.name);
  expect(navigateTab(normal, optionsUrl.replace('options.html', 'private.html'))).toBe(normal);
  const other = openExtensionOptionsTab(second.tabs, { ...page, client: { ...client } }, general);
  expect(other.tabs).toHaveLength(2);
  expect(other.activeId).not.toBe(first.activeId);
});

it('routes only the declared settings document to the viewer that opened the popup', async () => {
  let session = '';
  function Fixture() {
    session = useExtensionOptions({ tabs: [], open: true, onCloseTabs: closeTabs, onOpenExtensionOptions: openOptions },
      { entries: catalog, catalogClient: client }).viewerSession;
    return null;
  }
  await act(async () => root.render(<BrowserClientContext.Provider value={client}><Fixture /></BrowserClientContext.Provider>));
  const emit = (viewer: string, url: string) => {
    const event = browserEvent({ method: 'browser/extensionOptions', params: { session: viewer, extension: id, url } });
    if (event) listeners.forEach(listener => listener(event));
  };
  emit('another-viewer', general);
  emit(session, optionsUrl.replace(id, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'));
  emit(session, optionsUrl.replace('options.html', 'unrelated.html'));
  expect(matchesOptionsPage(page, 'https://example.org/options.html')).toBe(false);
  expect(openOptions).not.toHaveBeenCalled();
  emit(session, services);
  expect(openOptions).toHaveBeenCalledWith({ id, name: entry.name, optionsUrl, client }, services);
});

it('retains the settings tab after the extension routes to another of its documents', () => {
  const first = openExtensionOptionsTab([], page, optionsUrl);
  const settings = new URL('ui/preferences.html?layout=wide#appearance', optionsUrl).href;
  const redirected = navigateTab(first.tabs[0], settings);
  expect(redirected.url).toBe(settings);
  expect(openExtensionOptionsTab([redirected], page, optionsUrl).tabs).toEqual([redirected]);
  expect(navigateTab(redirected, settings.replace(id, 'another-extension'))).toBe(redirected);
  expect(navigateTab(redirected, settings.replace(id, 'user@' + id))).toBe(redirected);
  expect(moveTab(redirected, -1).url).toBe(optionsUrl);
});

it('opens external links only for the visible settings document that received the click', async () => {
  request.mockResolvedValue({});
  const onPopup = vi.fn(), onNavigate = vi.fn();
  const render = (active: boolean) => act(async () => {
    root.render(<ExtensionOptionsSurface page={page} url={optionsUrl} active={active} t={marketText('en')}
      command={null} onNavigate={onNavigate} onPopup={onPopup} />);
  });
  await render(false);
  const open = request.mock.calls[0][0].command;
  if (open.action !== 'extensions' || open.request.action !== 'panel') throw new Error('Expected an options panel');
  const { session } = open.request;
  const url = 'https://example.org/help?from=settings#links';
  const emit = (session: string, url: string) => {
    const event = browserEvent({ method: 'browser/extensionOptionsLink', params: { session, url } });
    if (event) listeners.forEach(listener => listener(event));
  };
  emit(session, url);
  await render(true);
  emit('another-panel', url);
  emit(session, 'file:///private.txt');
  emit(session, services);
  expect(onPopup).not.toHaveBeenCalled();
  emit(session, url);
  expect(onPopup).toHaveBeenCalledExactlyOnceWith(url);
  expect(onNavigate).not.toHaveBeenCalled();
});

it('ignores late action replies for a different tab and refreshes the clicked extension', async () => {
  let current: ReturnType<typeof useExtensionActions>;
  const complete: ((value: BrowserReply) => void)[] = [];
  request.mockImplementation(() => new Promise(resolve => complete.push(resolve)));
  function Fixture({ tabId }: { tabId: string }) {
    current = useExtensionActions(client, catalog, { tabId, url: 'https://same.example/', active: true });
    return null;
  }
  await act(async () => root.render(<Fixture tabId="react" />));
  await act(async () => root.render(<Fixture tabId="plain" />));
  const active = { ...entry, icon: 'react' }, inactive = { ...entry, icon: 'disabled' };
  await act(async () => complete[1]({ entries: [inactive] }));
  await act(async () => complete[0]({ entries: [active] }));
  expect(current!.entries).toEqual([inactive]);
  const click = current!.forClick(id);
  expect(request.mock.lastCall?.[0].command).toEqual({ action: 'extensions', request: { action: 'actions', tabId: 'plain', id } });
  await act(async () => root.render(<Fixture tabId="react" />));
  await act(async () => complete[2]({ entries: [inactive] }));
  await expect(click).resolves.toBeUndefined();
});

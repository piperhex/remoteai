// @vitest-environment jsdom
import { act, useContext } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BrowserNavigationContext, BrowserNavigationProvider } from '../../../../../shared/browser/BrowserNavigationProvider';
import { BrowserClientContext } from '../../../../../shared/file-preview/workspace/browserClient';
import { useManagedBrowserTabs } from '../../../../../shared/file-preview/workspace/useManagedBrowserTabs';
import type { BrowserClient, BrowserEvent, ManagedBrowserTab } from '../../../../../shared/browser/automation';

let root: Root;
let navigation: NonNullable<React.ContextType<typeof BrowserNavigationContext>>;
let listeners: Set<(event: BrowserEvent) => void>;
const sidebar = vi.fn(), menu = vi.fn(), localRequest = vi.fn();
const remoteRequest = vi.fn<BrowserClient['request']>();
let remote: BrowserClient;
const tab = (destination: ManagedBrowserTab['destination']): ManagedBrowserTab => ({
  id: crypto.randomUUID(), threadId: 'thread', url: 'https://example.com', title: 'Example', destination,
});
function Fixture({ active }: { active: boolean }) {
  navigation = useContext(BrowserNavigationContext)!;
  useManagedBrowserTabs({ threadId: 'thread', active, open: sidebar, close: vi.fn() });
  return null;
}
const render = async (active = true) => act(async () => root.render(
  <BrowserClientContext.Provider value={{ native: true, request: localRequest, subscribe: async () => () => {} }}>
    <BrowserNavigationProvider onOpen={menu}><BrowserClientContext.Provider value={remote}>
      <Fixture active={active} />
    </BrowserClientContext.Provider></BrowserNavigationProvider>
  </BrowserClientContext.Provider>));
beforeEach(() => {
  vi.clearAllMocks(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  remoteRequest.mockReset().mockResolvedValue({});
  listeners = new Set();
  remote = { native: false, request: remoteRequest, subscribe: async callback => {
    listeners.add(callback); return () => { listeners.delete(callback); };
  } };
  root = createRoot(document.createElement('div'));
});
afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); });

it('keeps the first link active when a browser mount and a link arrive in the same update', async () => {
  await render();
  const url = 'https://example.org/notes';
  await act(async () => {
    navigation.openWebsite(url, { resolved: true });
    navigation.browser.ensureInitialTab();
  });
  expect(navigation.browser.tabs).toMatchObject([{ url, id: navigation.browser.activeId }]);
  await act(async () => {
    navigation.browser.reset();
    navigation.browser.ensureInitialTab();
    navigation.browser.ensureInitialTab();
  });
  expect(navigation.browser.tabs).toMatchObject([{ url: '', id: navigation.browser.activeId }]);
});

it('opens background tab links in the mode of their opener', async () => {
  await render();
  await act(async () => { navigation.browser.onNewTab(true); });
  const privateId = navigation.browser.activeId;
  await act(async () => { navigation.browser.onNewTab(); });
  const regularId = navigation.browser.activeId;
  const child = async (opener: string) => {
    await act(async () => { navigation.browser.onPopup(opener, 'https://example.com/child'); });
    return navigation.browser.tabs.find(tab => tab.id === navigation.browser.activeId);
  };
  expect((await child(privateId))?.incognito).toBe(true);
  expect((await child(regularId))?.incognito).toBeFalsy();
});

it('keeps default and AgentHub tabs in the conversation while menu tabs retain their remote owner', async () => {
  await render();
  const first = tab(undefined), second = tab('agentHub'), third = tab('standalone');
  await act(async () => {
    for (const item of [first, second, third]) [...listeners].forEach(listener => listener({ type: 'opened', tab: item }));
  });
  expect(sidebar.mock.calls.map(([item]) => item.id)).toEqual([first.id, second.id]);
  expect(menu).toHaveBeenCalledTimes(1);
  expect(navigation.browser.tabs.map(item => item.id)).toEqual([third.id]);
  expect(navigation.browser.tabs[0].automationClient).toBe(remote);
  await act(async () => navigation.browser.onAction(third.id, 'reload'));
  expect(remoteRequest).toHaveBeenCalledWith({ threadId: 'thread', tabId: third.id, command: { action: 'reload' } });
  expect(localRequest).not.toHaveBeenCalled();
  await render(false);
  await act(async () => [...listeners].forEach(listener => listener({ type: 'closed', threadId: 'thread', tabId: third.id })));
  expect(navigation.browser.tabs).toHaveLength(0);
});

it('exits private browsing into a blank tab when all regular tabs belong to another window', async () => {
  await render();
  let regular = '', kept = '', closed = '';
  await act(async () => {
    regular = navigation.browser.onNewTab(false);
    kept = navigation.browser.onNewTab(true);
    closed = navigation.browser.onNewTab(true);
  });
  const windowTabs = navigation.browser.tabs.filter(tab => tab.id !== regular);
  let selected: string | undefined;
  await act(async () => { selected = navigation.browser.onExitIncognito(closed, windowTabs); });
  const browser = navigation.browser;
  expect(browser.tabs.map(tab => tab.id)).toEqual([regular, kept, selected]);
  expect(browser.activeId).toBe(selected);
  expect(browser.tabs[2]).toMatchObject({ url: '', incognito: false, history: [], headers: {} });
  expect(browser.tabs[1]).toBe(windowTabs[0]);
});

it('reopens an expired menu tab on its original host only after a user action', async () => {
  await render();
  const expired = tab('standalone');
  const replacement = { ...expired, id: crypto.randomUUID(), url: 'http://localhost:3002/next' };
  await act(async () => [...listeners].forEach(listener => listener({ type: 'opened', tab: expired })));
  remoteRequest.mockImplementation(async request => {
    if (request.tabId === expired.id) throw new Error('market.browserTabUnavailable');
    if (request.command.action === 'open') {
      expect(request.command).toMatchObject({ url: replacement.url, destination: 'standalone' });
      for (const listener of listeners) listener({ type: 'opened', tab: replacement });
      return { tab: replacement };
    }
    return {};
  });
  await act(async () => {
    navigation.browser.onNavigate(expired.id, replacement.url);
    navigation.browser.onAction(expired.id, 'reload');
  });
  expect(navigation.browser.tabs.map(entry => entry.id)).toEqual([replacement.id]);
  expect(navigation.browser.activeId).toBe(replacement.id);
  expect(remoteRequest).toHaveBeenLastCalledWith({ threadId: expired.threadId, tabId: replacement.id,
    command: { action: 'reload' } });
  expect(localRequest).not.toHaveBeenCalled();
});

it('keeps a live tab on transport failure and clears its single error after a successful retry', async () => {
  await render();
  const owned = tab('standalone');
  await act(async () => [...listeners].forEach(listener => listener({ type: 'opened', tab: owned })));
  remoteRequest.mockClear().mockRejectedValue(new Error('connection lost'));
  await act(async () => {
    navigation.browser.onAction(owned.id, 'reload');
    navigation.browser.onNavigate(owned.id, 'https://example.test/next');
  });
  expect(remoteRequest.mock.calls.map(([request]) => request.command.action)).toEqual(['reload', 'navigate']);
  expect(navigation.browser.tabs).toHaveLength(1);
  expect(navigation.browser.tabs[0].commandError).toBe('market.browserFailed');
  remoteRequest.mockResolvedValue({});
  await act(async () => navigation.browser.onAction(owned.id, 'reload'));
  expect(navigation.browser.tabs[0].commandError).toBeUndefined();
});

it('reconciles missed closures on return without moving focus from a manual tab', async () => {
  await render();
  const expired = tab('standalone'), kept = tab('standalone');
  await act(async () => {
    for (const item of [expired, kept]) for (const listener of listeners) listener({ type: 'opened', tab: item });
  });
  await act(async () => { navigation.browser.onNewTab(); });
  const manual = navigation.browser.activeId;
  await render(false);
  remoteRequest.mockResolvedValue({ tabs: [kept] });
  await render();
  expect(navigation.browser.tabs.map(entry => entry.id)).toEqual([kept.id, manual]);
  expect(navigation.browser.activeId).toBe(manual);
});

it('reloads the last accepted address when the remote screenshot has not caught up before cleanup', async () => {
  await render();
  const original = tab('standalone'), next = 'http://localhost:3002/new';
  await act(async () => navigation.openManaged(original, remote));
  await act(async () => navigation.browser.onNavigate(original.id, next));
  remoteRequest.mockRejectedValueOnce('market.browserTabUnavailable')
    .mockResolvedValueOnce({ tab: { ...original, id: crypto.randomUUID(), url: next } });
  await act(async () => navigation.browser.onAction(original.id, 'reload'));
  expect(remoteRequest).toHaveBeenLastCalledWith(expect.objectContaining({
    command: expect.objectContaining({ action: 'open', url: next }),
  }));
  expect(navigation.browser.tabs.map(entry => entry.url)).toEqual([next]);
});

it('reuses an uncertain open request and remembers a different address entered during retry', async () => {
  await render();
  const expired = tab('standalone');
  const replacement = { ...expired, id: crypto.randomUUID() };
  const next = 'https://example.test/retry';
  await act(async () => navigation.openManaged(expired, remote));
  remoteRequest.mockClear()
    .mockRejectedValueOnce('market.browserTabUnavailable').mockRejectedValueOnce(new Error('timeout'))
    .mockRejectedValueOnce('market.browserTabUnavailable').mockResolvedValueOnce({ tab: replacement })
    .mockResolvedValueOnce({});
  await act(async () => navigation.browser.onAction(expired.id, 'reload'));
  await act(async () => navigation.browser.onNavigate(expired.id, next));
  const calls = remoteRequest.mock.calls.map(([request]) => request);
  expect(calls[3]).toEqual(calls[1]);
  expect(calls[4]).toMatchObject({ tabId: replacement.id, command: { action: 'navigate', url: next } });
  remoteRequest.mockRejectedValueOnce('market.browserTabUnavailable')
    .mockResolvedValueOnce({ tab: { ...replacement, id: crypto.randomUUID(), url: next } });
  await act(async () => navigation.browser.onAction(replacement.id, 'reload'));
  expect(remoteRequest).toHaveBeenLastCalledWith(expect.objectContaining({
    command: expect.objectContaining({ action: 'open', url: next }),
  }));
});

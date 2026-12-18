// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { message } from 'antd';
import { BrowserNavigationContext } from '../../../../shared/browser/BrowserNavigationProvider';
import { useStandaloneLink } from '../../../../shared/browser/useStandaloneLink';
import type { BrowserClient, BrowserReply } from '../../../../shared/browser/automation';
import { BrowserClientContext } from '../../../../shared/file-preview/workspace/browserClient';
import { useWebsiteTabs } from '../../../../shared/file-preview/workspace/useWebsiteTabs';
import { LoungeMessageText } from '../../../../shared/lounge/LoungeMessageText';

vi.mock('../../../../shared/platform/localBackend', () => ({
  isHostedWebApp: true, isDesktopApp: false, invoke: vi.fn(),
}));
vi.mock('antd', async original => ({ ...await original<typeof import('antd')>(), message: { error: vi.fn() } }));

const url = 'https://example.org/?a=1&a=2#docs';
const tab = { id: 'test', threadId: 'lounge-test', url, title: 'Example' };
const request = vi.fn<BrowserClient['request']>();
const client: BrowserClient = { native: false, subscribe: vi.fn(), request };
const openManaged = vi.fn(), openWebsite = vi.fn();
let root: Root, host: HTMLDivElement, link: HTMLAnchorElement;

let openNote: ReturnType<typeof useStandaloneLink>;
function NoteLink() {
  openNote = useStandaloneLink('notes');
  return null;
}

function Fixture() {
  const browser = useWebsiteTabs();
  return <BrowserNavigationContext.Provider value={{ browser, openManaged, openWebsite, openResource: vi.fn() }}>
    <LoungeMessageText text={'[项目说明](' + url + ')'} />
    <NoteLink />
  </BrowserNavigationContext.Provider>;
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.clearAllMocks();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(
    <BrowserClientContext.Provider value={client}><Fixture /></BrowserClientContext.Provider>));
  link = host.querySelector('a')!;
});
afterEach(async () => {
  await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals();
});

it('requests exactly one managed standalone tab after activation and keeps the query and fragment', async () => {
  expect(link.hasAttribute('href')).toBe(false);
  expect(link.getAttribute('role')).toBe('link');
  expect(request).not.toHaveBeenCalled();
  request.mockResolvedValueOnce({ tab });
  await act(async () => { link.click(); link.click(); });
  expect(request).toHaveBeenCalledExactlyOnceWith({ threadId: expect.stringMatching(/^lounge-/),
    command: { action: 'open', destination: 'standalone', url, requestId: expect.any(String) } });
  expect(openManaged).toHaveBeenCalledExactlyOnceWith(tab, client, true);
  expect(openWebsite).not.toHaveBeenCalled();
});

it('opens a separate Notes tab once and keeps it in the background if the note was closed', async () => {
  const noteTab = { ...tab, threadId: 'notes-test' };
  request.mockResolvedValueOnce({ tab: noteTab });
  let active = true;
  await act(async () => {
    const first = openNote!(url, () => active);
    const duplicate = openNote!(url, () => active);
    active = false;
    await Promise.all([first, duplicate]);
  });
  expect(request).toHaveBeenCalledExactlyOnceWith({ threadId: expect.stringMatching(/^notes-/),
    command: { action: 'open', destination: 'standalone', url, requestId: expect.any(String) } });
  expect(openManaged).toHaveBeenCalledExactlyOnceWith(noteTab, client, false);
  expect(openWebsite).not.toHaveBeenCalled();
});

it('reports an unavailable tab without an external fallback or an automatic retry', async () => {
  request.mockResolvedValueOnce({});
  await act(async () => { link.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  expect(request).toHaveBeenCalledTimes(1);
  expect(openManaged).not.toHaveBeenCalled();
  expect(openWebsite).not.toHaveBeenCalled();
  expect(message.error).toHaveBeenCalledTimes(1);
});

it('leaves a late tab in the background after navigating away', async () => {
  let finish!: (reply: BrowserReply) => void;
  request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await act(async () => link.click());
  await act(async () => root.render(null));
  await act(async () => finish({ tab }));
  expect(openManaged).toHaveBeenCalledExactlyOnceWith(tab, client, false);
});

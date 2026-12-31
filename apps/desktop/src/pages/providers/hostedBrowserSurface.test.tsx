// @vitest-environment jsdom
import { ToolFeed } from '../../remoteChat/toolFeed.fixture';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ProviderBrowserSurface } from '../../../../../shared/browser/managed/ProviderBrowserSurface';
import { BrowserFrame } from '../../../../../shared/browser/managed/BrowserFrame';
import { WebsiteBrowserSurface } from '../../../../../shared/file-preview/workspace/ManagedBrowserSurface';
import { BrowserClientContext } from '../../../../../shared/file-preview/workspace/browserClient';
import { createBrowserTab } from '../../../../../shared/provider-market/browserState';
import { marketText } from '../../../../../shared/provider-market/i18n';
import { openExternalUrl } from '../../../../../shared/platform/openExternalUrl';
import type { BrowserClient } from '../../../../../shared/browser/automation';

const platform = vi.hoisted(() => ({ hosted: true }));
vi.mock('../../../../../shared/platform/localBackend', () => ({
  get isHostedWebApp() { return platform.hosted; }, isDesktopApp: false, invoke: vi.fn(),
}));
vi.mock('../../../../../shared/platform/openExternalUrl', () => ({ openExternalUrl: vi.fn() }));
let root: Root, container: HTMLDivElement;
const loading = vi.fn();
const props = (url = 'https://example.test/page', headers = {}) => ({
  tab: { ...createBrowserTab(), url, headers }, active: true, command: null,
  onNavigate: vi.fn(), onPopup: vi.fn(), onLoadingChange: loading, t: marketText('en'),
});
beforeEach(() => {
  vi.clearAllMocks(); platform.hosted = true;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); vi.useRealTimers();
});

it.each([ProviderBrowserSurface, WebsiteBrowserSurface])('never creates an external frame or auto-opens an ordinary tab',
  async Surface => {
    await act(async () => root.render(<Surface {...props()} />));
    expect(container.querySelector('iframe, a[href]')).toBeNull();
    expect(openExternalUrl).not.toHaveBeenCalled();
    expect(loading).toHaveBeenCalledWith(false);
    let finish!: () => void;
    vi.mocked(openExternalUrl).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await act(async () => { container.querySelector('button')!.click(); container.querySelector('button')!.click(); });
    expect(openExternalUrl).toHaveBeenCalledExactlyOnceWith('https://example.test/page');
    await act(async () => finish());
  });

it.each(['javascript:alert(1)', 'https://user:pass@example.test/', ''])('does not offer an opener for %s', async url => {
  await act(async () => root.render(<ProviderBrowserSurface {...props(url)} />));
  expect(container.querySelector('button, iframe, a[href]')).toBeNull();
});

it('keeps custom headers explicit instead of silently dropping them in the host browser', async () => {
  await act(async () => root.render(<ProviderBrowserSurface {...props('https://example.test', { Authorization: 'test' })} />));
  expect(container.querySelector('button, iframe')).toBeNull();
  expect(openExternalUrl).not.toHaveBeenCalled();
  expect(container.textContent).not.toContain('Authorization');
});

it('shows an opener failure without falling back to browser navigation', async () => {
  vi.mocked(openExternalUrl).mockRejectedValueOnce(new Error('unavailable'));
  await act(async () => root.render(<BrowserFrame {...props()} onError={vi.fn()} />));
  await act(async () => container.querySelector('button')!.click());
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  expect(container.querySelector('iframe, a[href]')).toBeNull();
});

it('preserves standalone Web framing', async () => {
  platform.hosted = false;
  await act(async () => root.render(<BrowserFrame {...props()} onError={vi.fn()} />));
  expect(container.querySelector('iframe')?.src).toBe('https://example.test/page');
  expect(openExternalUrl).not.toHaveBeenCalled();
});

it('subscribes to the active preview without periodic capture requests and detaches when hidden', async () => {
  vi.useFakeTimers();
  const feed = new ToolFeed();
  const request = vi.fn<BrowserClient['request']>(async () => ({ tabs: [] }));
  const client: BrowserClient = { native: false, request, subscribe: async () => () => {}, watch: feed.watch };
  const owned = props();
  owned.tab = { ...owned.tab, automationThread: 'owned-thread' } as typeof owned.tab;
  const render = (active: boolean) => act(async () => root.render(<BrowserClientContext.Provider value={client}>
    <WebsiteBrowserSurface {...owned} active={active} /></BrowserClientContext.Provider>));
  await render(true);
  expect([...feed.watches][0].body).toEqual({ operation: 'browserView',
    view: { kind: 'page', threadId: 'owned-thread', tabId: owned.tab.id } });
  await act(async () => feed.push('browserView', { result: { image: { mimeType: 'image/png', data: 'frame' } } }));
  expect(container.querySelector('img')?.src).toBe('data:image/png;base64,frame');
  await act(async () => vi.advanceTimersByTimeAsync(300_000));
  expect(request.mock.calls.some(([value]) => value.command.action === 'screenshot')).toBe(false);
  await render(false);
  expect(feed.watches.size).toBe(0);
});

it('reads an older host only once and stops after unmount', async () => {
  vi.useFakeTimers();
  let finish!: (value: Awaited<ReturnType<BrowserClient['request']>>) => void;
  const request = vi.fn<BrowserClient['request']>(async ({ command }) => command.action === 'screenshot'
    ? new Promise(resolve => { finish = resolve; }) : { tabs: [] });
  const stop = vi.fn();
  const client: BrowserClient = { native: false, request, subscribe: async () => stop };
  const owned = props(); owned.tab = { ...owned.tab, automationThread: 'owned-thread' } as typeof owned.tab;
  await act(async () => root.render(<BrowserClientContext.Provider value={client}>
    <WebsiteBrowserSurface {...owned} /></BrowserClientContext.Provider>));
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(request.mock.calls.filter(([value]) => value.command.action === 'screenshot')).toHaveLength(1);
  await act(async () => { finish({ result: { image: { mimeType: 'image/png', data: 'fixture' } } }); });
  expect(container.querySelector('img')?.src).toBe('data:image/png;base64,fixture');
  await act(async () => vi.advanceTimersByTimeAsync(60_000));
  expect(request.mock.calls.filter(([value]) => value.command.action === 'screenshot')).toHaveLength(1);
  expect(container.querySelector('iframe')).toBeNull();
  await act(async () => root.render(null));
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(request).toHaveBeenCalledTimes(2); expect(stop).toHaveBeenCalledOnce();
});

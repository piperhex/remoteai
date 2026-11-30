// @vitest-environment jsdom
import { act } from 'react';
import { ConfigProvider } from 'antd';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ClaudeBrowserActions } from '../../../../../shared/accounts/ClaudeBrowserActions';

const host = vi.hoisted(() => ({ hosted: true, backend: true, invoke: vi.fn() }));
vi.mock('../../../../../shared/platform/localBackend', () => ({
  get hasLocalBackend() { return host.backend; }, get isHostedWebApp() { return host.hosted; }, invoke: host.invoke,
}));
vi.mock('../../../../../shared/localization/uiText', () => ({ uiText: (key: string) => key }));
const url = 'https://claude.ai/oauth/authorize?state=fixture';
let root: Root;
let container: HTMLDivElement;
const button = (text: string) => [...document.querySelectorAll('button')]
  .find(element => element.textContent?.includes(text))!;

beforeEach(() => {
  vi.clearAllMocks(); host.hosted = true; host.backend = true; host.invoke.mockResolvedValue(true);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const computed = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation(element => computed(element));
  vi.spyOn(window, 'open').mockReturnValue(null);
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount()); container.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});
async function render() {
  await act(async () => root.render(<ConfigProvider theme={{ token: { motion: false } }}>
    <ClaudeBrowserActions url={url} />
  </ConfigProvider>));
}

it.each([false, true])('opens authorization on the client with privateMode=%s', async privateMode => {
  await render();
  expect(document.body.textContent).toContain('client.desktopMisc.claudeLoginOnClientNotice');
  expect(host.invoke).not.toHaveBeenCalled();
  await act(async () => button(privateMode
    ? 'client.officialAccounts.browserPrivate' : 'client.officialAccounts.browserNormal').click());
  expect(host.invoke).toHaveBeenCalledExactlyOnceWith('open_claude_authorization', { url, privateMode });
  expect(window.open).not.toHaveBeenCalled();
});

it('keeps private-mode failure manual on the client without opening another browser', async () => {
  host.invoke.mockResolvedValue(false);
  await render();
  await act(async () => button('client.officialAccounts.browserPrivate').click());
  expect(document.body.textContent).toContain('client.desktopMisc.privateLoginOnClientManual');
  expect(document.querySelector<HTMLInputElement>('input')?.value).toBe(url);
  expect(host.invoke).toHaveBeenCalledOnce(); expect(window.open).not.toHaveBeenCalled();
});

it('shows host errors without opening the visiting browser', async () => {
  host.invoke.mockRejectedValue(new Error('fixture failure'));
  await render();
  await act(async () => button('client.officialAccounts.browserNormal').click());
  expect(document.body.textContent).toContain('client.officialAccounts.openBrowserFailed');
  expect(window.open).not.toHaveBeenCalled();
});

it('preserves native host commands and standalone web browser behavior', async () => {
  host.hosted = false;
  await render();
  expect(document.body.textContent).not.toContain('client.desktopMisc.claudeLoginOnClientNotice');
  await act(async () => button('client.officialAccounts.browserNormal').click());
  expect(host.invoke).toHaveBeenCalledOnce();
  host.backend = false; host.invoke.mockClear();
  await act(async () => button('client.officialAccounts.openBrowser').click());
  await act(async () => button('client.officialAccounts.browserNormal').click());
  expect(host.invoke).not.toHaveBeenCalled(); expect(window.open).toHaveBeenCalledWith(url, '_blank', 'noopener,noreferrer');
});

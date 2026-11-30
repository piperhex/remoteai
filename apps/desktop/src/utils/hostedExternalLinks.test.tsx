// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { message } from 'antd';
import { ExternalWebsiteLink, openExternalWebsite } from '../../../../shared/browser/ExternalWebsiteLink';
import { CliInstallLink } from '../../../../shared/cli-gui/CliInstallLink';

const platform = vi.hoisted(() => ({ hosted: true, desktop: false, invoke: vi.fn(), nativeOpen: vi.fn() }));
vi.mock('../../../../shared/platform/localBackend', () => ({
  get isHostedWebApp() { return platform.hosted; }, get isDesktopApp() { return platform.desktop; },
  invoke: platform.invoke,
}));
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => platform.desktop }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: platform.nativeOpen }));
vi.mock('antd', async original => ({ ...await original<object>(), message: { error: vi.fn() } }));
let root: Root;
const url = 'https://example.invalid/official-guide';

beforeEach(() => {
  platform.hosted = true; platform.desktop = false;
  platform.invoke.mockResolvedValue(undefined); platform.nativeOpen.mockResolvedValue(undefined);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(window, 'open').mockReturnValue(null);
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount()); document.body.replaceChildren();
  vi.clearAllMocks(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});

it.each([{ type: 'click', ctrlKey: false }, { type: 'click', ctrlKey: true },
  { type: 'auxclick', ctrlKey: false }])('routes hosted $type ctrl=$ctrlKey to the serving client', async gesture => {
  act(() => root.render(<ExternalWebsiteLink href={url}>Guide</ExternalWebsiteLink>));
  const link = document.querySelector('a')!;
  expect(link.hasAttribute('href')).toBe(false);
  expect(link.getAttribute('role')).toBe('link');
  expect(link.tabIndex).toBe(0);
  const event = new MouseEvent(gesture.type, { bubbles: true, cancelable: true,
    ctrlKey: gesture.ctrlKey, button: gesture.type === 'auxclick' ? 1 : 0 });
  await act(async () => { link.dispatchEvent(event); });
  expect(event.defaultPrevented).toBe(true);
  expect(platform.invoke).toHaveBeenCalledExactlyOnceWith('hosted_open_url', { url });
  expect(window.open).not.toHaveBeenCalled(); expect(platform.nativeOpen).not.toHaveBeenCalled();
});

it('keeps hosted links keyboard accessible without a navigable URL', async () => {
  act(() => root.render(<ExternalWebsiteLink href={url}>Guide</ExternalWebsiteLink>));
  await act(async () => { document.querySelector('a')!.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
  expect(platform.invoke).toHaveBeenCalledExactlyOnceWith('hosted_open_url', { url });
});

it.each([false, true])('preserves existing non-hosted anchor navigation (desktop=%s)', async desktop => {
  platform.hosted = false; platform.desktop = desktop;
  act(() => root.render(<ExternalWebsiteLink href={url}>Guide</ExternalWebsiteLink>));
  const link = document.querySelector('a')!;
  const event = new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true });
  await act(async () => { link.dispatchEvent(event); });
  expect(link.href).toBe(url); expect(link.target).toBe('_blank'); expect(event.defaultPrevented).toBe(false);
  expect(platform.invoke).not.toHaveBeenCalled(); expect(platform.nativeOpen).not.toHaveBeenCalled();
});

it('keeps native CLI installation links on the native opener', async () => {
  platform.hosted = false; platform.desktop = true;
  act(() => root.render(<CliInstallLink engine="claude" officialOnly />));
  await act(async () => { document.querySelector('a')!.click(); });
  expect(platform.nativeOpen).toHaveBeenCalledExactlyOnceWith(
    'https://code.claude.com/docs/en/setup#install-claude-code');
  expect(platform.invoke).not.toHaveBeenCalled(); expect(window.open).not.toHaveBeenCalled();
});

it('keeps the standalone Web action in the visiting browser', async () => {
  platform.hosted = false;
  await openExternalWebsite(url);
  expect(window.open).toHaveBeenCalledExactlyOnceWith(url, '_blank', 'noopener,noreferrer');
  expect(platform.invoke).not.toHaveBeenCalled(); expect(platform.nativeOpen).not.toHaveBeenCalled();
});

it('reports a rejected hosted request without falling back to browser navigation', async () => {
  platform.invoke.mockRejectedValueOnce(new Error('Unavailable'));
  await expect(openExternalWebsite(url)).resolves.toBeUndefined();
  expect(message.error).toHaveBeenCalledWith(expect.objectContaining({
    style: { maxWidth: 400, marginInline: 'auto' },
  }));
  expect(window.open).not.toHaveBeenCalled(); expect(platform.nativeOpen).not.toHaveBeenCalled();
});

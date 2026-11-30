import { beforeEach, expect, it, vi } from 'vitest';

const platform = vi.hoisted(() => ({ hosted: true, desktop: false, invoke: vi.fn(), openUrl: vi.fn() }));
vi.mock('../../../../shared/platform/localBackend', () => ({
  get isHostedWebApp() { return platform.hosted; }, get isDesktopApp() { return platform.desktop; },
  invoke: platform.invoke,
}));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: platform.openUrl }));
import { openExternalUrl } from '../../../../shared/platform/openExternalUrl';

beforeEach(() => { vi.clearAllMocks(); platform.hosted = true; platform.desktop = false; });

it('asks the serving client to open a hosted link without a browser navigation', async () => {
  await openExternalUrl('https://example.test/path');
  expect(platform.invoke).toHaveBeenCalledWith('hosted_open_url', { url: 'https://example.test/path' });
  expect(platform.openUrl).not.toHaveBeenCalled();
});

it('preserves native opener behavior', async () => {
  platform.hosted = false; platform.desktop = true;
  await openExternalUrl('https://example.test');
  expect(platform.openUrl).toHaveBeenCalledWith('https://example.test');
  expect(platform.invoke).not.toHaveBeenCalled();
});

import { expect, it, vi } from 'vitest';
import { desktopClient } from '../../../../shared/remote-desktop/protocol';
import {
  orientTablet, tabletCapabilities, tabletErrorKey, tabletHostPlatform, tabletHosts, tabletMode, tabletTargets,
} from '../../../../shared/remote-desktop/tablet';
import { discoveryEntriesFor } from '../../../../shared/navigation/discovery';

const mode = { width: 3200, height: 2136, fps: 144 };
const tablet = { deviceId: 'pad', name: 'Tablet', online: true, platform: 'Android' };
const pc = { ...tablet, deviceId: 'pc', platform: 'Windows' };

it('shows the initiator only in desktop discovery, even with a mobile icon registered', () => {
  const icons = { 'tablet-display': 1, devices: 2 };
  expect(discoveryEntriesFor(icons).map(tool => tool.page)).toContain('tablet-display');
  expect(discoveryEntriesFor(icons, 'mobile').map(tool => tool.page)).toEqual(['devices']);
});

it('separates online Windows and Mac sources from Android targets', () => {
  const mac = { ...pc, deviceId: 'mac', platform: 'macOS' };
  const devices = [pc, tablet, { ...tablet, online: false }, { ...tablet, deviceId: '' },
    mac, { ...mac, online: false }, { ...pc, platform: 'linux' }, { ...pc, online: false }];
  expect(tabletHosts(devices)).toEqual([pc, mac]);
  expect(tabletTargets(devices)).toEqual([tablet]);
  expect([' MacOS ', 'darwin', 'MacIntel', 'Win32', 'iOS', 'android'].map(tabletHostPlatform))
    .toEqual(['macos', 'macos', 'macos', 'windows', undefined, undefined]);
  expect(tabletErrorKey(new Error('client.tabletDisplay.macPermissions'))).toBe('client.tabletDisplay.macPermissions');
});

it('offers the highest supported panel timing first and rejects impossible receiver modes', () => {
  const fallback = { width: 1920, height: 1080, fps: 60 };
  const slow = { ...mode, fps: 120 };
  expect(tabletCapabilities({ model: 'Pad', modes: [slow, mode, fallback, mode] }).modes)
    .toEqual([mode, slow, fallback]);
  expect(orientTablet(mode, false)).toEqual({ width: 2136, height: 3200, fps: 144 });
  for (const invalid of [{ width: 319 }, { height: 2137 }, { fps: 145 }, { fps: 0 }, { width: 4096, height: 4096 }]) {
    expect(() => tabletMode({ ...mode, ...invalid })).toThrow('modeError');
  }
  expect(() => tabletCapabilities({ model: 'x', modes: [] })).toThrow('modeError');
  expect(() => tabletCapabilities({ model: 'x', modes: Array(9).fill(mode) })).toThrow('modeError');
  expect(tabletErrorKey('arbitrary error from older host')).toBe('client.tabletDisplay.unsupported');
});

it('sends only PC control requests to a remote computer and never requests its primary screen', async () => {
  const request = vi.fn(async () => undefined);
  const { tablet } = desktopClient(request as Parameters<typeof desktopClient>[0]);
  await tablet!.inspect('pad');
  await tablet!.connect({ deviceId: 'pad', mode, policy: 'usb' });
  await tablet!.refresh('pad');
  await tablet!.setToolsVisible('pad', false);
  await tablet!.disconnect('pad');
  for (const [index, body] of [
    { action: 'inspect', deviceId: 'pad' },
    { action: 'connect', deviceId: 'pad', mode, policy: 'usb' },
    { action: 'refresh', deviceId: 'pad' },
    { action: 'tools', deviceId: 'pad', visible: false },
    { action: 'disconnect', deviceId: 'pad' },
  ].entries()) expect(request).toHaveBeenNthCalledWith(index + 1, {
    operation: 'remoteDesktop', action: 'tabletV1', request: body,
  });
});

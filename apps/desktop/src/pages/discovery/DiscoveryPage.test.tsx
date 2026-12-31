// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { resources as clientMessages } from '@remoteai/i18n/client';
import { expect, it, vi } from 'vitest';
import { deviceLabelParts, discoveryEntries, discoveryEntriesFor, isDiscoveryPage, primaryNavigationPage }
  from '../../../../../shared/navigation/discovery';
import { translate } from '../../i18n';
import { DiscoveryPage } from './DiscoveryPage';

const backend = vi.hoisted(() => ({
  hasLocalBackend: true, isHostedWebApp: false, invoke: vi.fn().mockRejectedValue(new Error('offline')),
}));
vi.mock('../../../../../shared/platform/localBackend', () => backend);
const { invoke } = backend;

it('offers drawing boards only on hosts with a board entry and keeps their shared order', () => {
  const items = discoveryEntriesFor({ boards: true, notes: true, 'mind-map': true });
  expect(items.map(entry => entry.page)).toEqual(['notes', 'mind-map', 'boards']);
  expect(discoveryEntriesFor({ notes: true })).toEqual([items[0]]);
  expect(discoveryEntries.map(entry => entry.page)).not.toContain('boards');
  expect(isDiscoveryPage('boards')).toBe(true);
  expect(primaryNavigationPage('boards')).toBe('discover');
});

it('keeps presentations beside workbooks on desktop and preserves the legacy list', () => {
  const icons = { presentations: true, workbooks: true, 'mind-map': true };
  expect(discoveryEntriesFor(icons).map(entry => entry.page)).toEqual(['workbooks', 'presentations', 'mind-map']);
  expect(discoveryEntriesFor(icons, 'mobile').map(entry => entry.page))
    .toEqual(['workbooks', 'mind-map', 'presentations']);
  expect(discoveryEntriesFor(icons, 'mobile').at(-1)?.label).toBe('client.discovery.ppt');
  expect(discoveryEntriesFor(icons)[1].label).toBe('client.presentations.title');
  expect(discoveryEntries.map(entry => entry.page)).not.toContain('presentations');
  expect(primaryNavigationPage('presentations')).toBe('discover');
});

it('names Remote Desktop only on the mobile devices card and preserves its destination', () => {
  const icons = { devices: true };
  const devices = { page: 'devices', label: 'client.app.devices' };
  expect(discoveryEntriesFor(icons, 'mobile')).toEqual([
    { page: 'devices', label: 'client.discovery.devicesAndRemoteDesktop' },
  ]);
  expect(discoveryEntriesFor(icons)).toEqual([devices]);
  expect(discoveryEntries).toContainEqual(devices);
  expect(primaryNavigationPage('devices')).toBe('discover');
});

it('wraps the compact device label at the ampersand without changing translated text', () => {
  const key = 'client.discovery.devicesAndRemoteDesktop';
  expect(deviceLabelParts(clientMessages.zh[key])).toEqual(['设备&', '远程桌面']);
  for (const messages of Object.values(clientMessages)) {
    expect(deviceLabelParts(messages[key]).join('')).toBe(messages[key]);
  }
});

it('identifies hosted browser layouts at click time and keeps previews local', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  backend.isHostedWebApp = true;
  invoke.mockClear();
  const open = vi.fn();
  try {
    await act(async () => root.render(<DiscoveryPage onOpen={open} pins={{ pinned: [], toggle: vi.fn() }}
      t={(key, values) => translate('en', key, values)} />));
    const first = host.querySelector<HTMLElement>('button img')!;
    for (const matches of [true, false]) {
      vi.stubGlobal('matchMedia', () => ({ matches }));
      await act(async () => first.click());
    }
    backend.hasLocalBackend = false;
    await act(async () => first.click());
    expect(open).toHaveBeenCalledTimes(3);
    expect(invoke.mock.calls).toEqual([
      ['report_discovery_click', { card: 'remoteDesktop', mobile: false }],
      ['report_discovery_click', { card: 'remoteDesktop', mobile: true }],
    ]);
  } finally {
    backend.isHostedWebApp = false;
    backend.hasLocalBackend = true;
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('opens each tool from the card and toggles only its shortcut from the pin', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const open = vi.fn();
  const toggle = vi.fn();
  const pages = ['remoteDesktop', 'tablet-display', 'android-display', 'portMappings', 'ports', 'ssh', 'logDiagnostics', 'coze',
    'sessions', 'tokens', 'totp', 'mailbox', 'webhooks', 'notes', 'workbooks', 'presentations', 'mind-map', 'boards'];
  try {
    await act(async () => root.render(<DiscoveryPage onOpen={open} pins={{ pinned: ['ssh'], toggle }}
      t={(key, values) => translate('en', key, values)} />));
    for (const target of ['img', 'strong']) {
      open.mockClear();
      invoke.mockClear();
      const targets = host.querySelectorAll<HTMLElement>(`button ${target}`);
      await act(async () => targets.forEach(element => element.click()));
      expect(open.mock.calls.map(([page]) => page)).toEqual(pages);
      expect(invoke.mock.calls).toEqual(pages.filter(page =>
        !['tablet-display', 'android-display', 'presentations', 'webhooks'].includes(page))
        .map(card => ['report_discovery_click', { card }]));
    }
    expect(toggle).not.toHaveBeenCalled();
    open.mockClear();
    invoke.mockClear();
    const pins = host.querySelectorAll<HTMLButtonElement>('button[aria-pressed]');
    await act(async () => pins.forEach(pin => pin.click()));
    expect(toggle.mock.calls.map(([page]) => page)).toEqual(pages);
    expect(open).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

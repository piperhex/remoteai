// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { discoveryEntries, discoveryEntriesFor, isDiscoveryPage, primaryNavigationPage }
  from '../../../../../shared/navigation/discovery';
import { translate } from '../../i18n';
import { DiscoveryPage } from './DiscoveryPage';

vi.mock('../../../../../shared/platform/localBackend', () => ({ hasLocalBackend: true }));

it('offers drawing boards only on hosts with a board entry and keeps their shared order', () => {
  const items = discoveryEntriesFor({ boards: true, notes: true, 'mind-map': true });
  expect(items.map(entry => entry.page)).toEqual(['notes', 'mind-map', 'boards']);
  expect(discoveryEntriesFor({ notes: true })).toEqual([items[0]]);
  expect(discoveryEntries.map(entry => entry.page)).not.toContain('boards');
  expect(isDiscoveryPage('boards')).toBe(true);
  expect(primaryNavigationPage('boards')).toBe('discover');
});

it('opens each tool from the card and toggles only its shortcut from the pin', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const open = vi.fn();
  const toggle = vi.fn();
  const pages = ['remoteDesktop', 'portMappings', 'ports', 'ssh', 'logDiagnostics', 'coze', 'sessions',
    'tokens', 'totp', 'mailbox', 'notes', 'workbooks', 'mind-map', 'boards'];
  try {
    await act(async () => root.render(<DiscoveryPage onOpen={open} pins={{ pinned: ['ssh'], toggle }}
      t={(key, values) => translate('en', key, values)} />));
    for (const target of ['img', 'strong']) {
      open.mockClear();
      const targets = host.querySelectorAll<HTMLElement>(`button ${target}`);
      await act(async () => targets.forEach(element => element.click()));
      expect(open.mock.calls.map(([page]) => page)).toEqual(pages);
    }
    expect(toggle).not.toHaveBeenCalled();
    open.mockClear();
    const pins = host.querySelectorAll<HTMLButtonElement>('button[aria-pressed]');
    await act(async () => pins.forEach(pin => pin.click()));
    expect(toggle.mock.calls.map(([page]) => page)).toEqual(pages);
    expect(open).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { translate } from '../../i18n';
import { DiscoveryPage } from './DiscoveryPage';

vi.mock('../../../../../shared/platform/localBackend', () => ({ hasLocalBackend: true }));

it('opens the corresponding page on a single click anywhere on a card without changing its pin', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const open = vi.fn();
  const toggle = vi.fn();
  const pages = ['remoteDesktop', 'portMappings', 'ssh', 'logDiagnostics', 'coze', 'sessions', 'tokens', 'totp'];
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
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

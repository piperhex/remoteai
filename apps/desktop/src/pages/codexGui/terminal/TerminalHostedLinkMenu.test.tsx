// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { TerminalLinkMenu } from '../../../../../../shared/terminal/views/TerminalLinkMenu';
import type { TerminalApi } from '../../../../../../shared/terminal/types';

vi.mock('../../../../../../shared/platform/localBackend', () => ({ isHostedWebApp: true }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn() }));
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
afterEach(() => vi.restoreAllMocks());

async function fixture(openLinkOnHost?: TerminalApi['openLinkOnHost']) {
  const root = createRoot(document.createElement('div'));
  const close = vi.fn();
  const api: TerminalApi = { open: vi.fn(), write: vi.fn(), resize: vi.fn(), close: vi.fn(), openLinkOnHost };
  const browserOpen = vi.spyOn(window, 'open');
  await act(async () => root.render(<TerminalLinkMenu
    target={{ url: 'http://localhost:3000/', x: 10, y: 10 }} id="terminal-owned" api={api}
    close={close} translate={value => value} />));
  const buttons = [...document.querySelectorAll('button')];
  expect(buttons.map(button => button.textContent)).toEqual(['client.terminal.openOnHostBrowser']);
  await act(async () => buttons[0].click());
  return { root, close, browserOpen };
}

it('opens hosted links on the client without a browser-side request or popup', async () => {
  const hostOpen = vi.fn(async () => undefined);
  const { root, close, browserOpen } = await fixture(hostOpen);
  try {
    expect(hostOpen).toHaveBeenCalledExactlyOnceWith('terminal-owned', 'http://localhost:3000/');
    expect(browserOpen).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
  } finally { await act(async () => root.unmount()); }
});

it('reports unavailable host support and never falls back to direct browser networking', async () => {
  const { root, close, browserOpen } = await fixture();
  try {
    expect(browserOpen).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alert"]')).not.toBeNull();
  } finally { await act(async () => root.unmount()); }
});

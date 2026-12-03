// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DownloadFileIcon } from '../../../../shared/downloads/desktop/DownloadFileIcon';
import type { DownloadTask } from '../../../../shared/downloads/types';

const readIcon = vi.hoisted(() => vi.fn());
vi.mock('../../../../shared/downloads/backend', () => ({ downloadBackend: () => ({ icon: readIcon }) }));
const png = 'data:image/png;base64,'
  + 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0x8AAAAASUVORK5CYII=';
const task: DownloadTask = { id: 'first', name: 'product.msi', received: 0, size: 10,
  status: 'downloading', createdAt: 1, message: '',
  source: { owner: 'owner', deviceId: 'peer', deviceName: 'PC', path: 'product.msi', scope: 'computer' } };
let host: HTMLDivElement, root: ReturnType<typeof createRoot>;
const render = (changes: Partial<DownloadTask>) =>
  act(async () => root.render(<DownloadFileIcon task={{ ...task, ...changes }} />));

beforeEach(() => {
  host = document.createElement('div'); root = createRoot(host);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private callback: (entries: { isIntersecting: boolean }[]) => void) {}
    observe() { this.callback([{ isIntersecting: true }]); }
    disconnect() {}
  });
  readIcon.mockReset();
});
afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); });

it('uses source artwork before completion and keeps it when the device goes offline', async () => {
  await render({ icon: png });
  expect(host.querySelector('img')?.src).toBe(png);
  await render({ status: 'ready', icon: png });
  expect(host.querySelector('img')?.src).toBe(png);
  expect(readIcon).not.toHaveBeenCalled();
});

it('loads a historical file once by ID and keeps the type glyph if its image fails', async () => {
  readIcon.mockResolvedValue(png);
  await render({ icon: 'https://untrusted.test/icon.png' });
  expect(host.querySelector('svg')).toBeTruthy();
  expect(readIcon).not.toHaveBeenCalled();
  await render({ status: 'completed', icon: 'https://untrusted.test/icon.png' });
  await render({ status: 'completed', received: 10 });
  expect(readIcon).toHaveBeenCalledExactlyOnceWith('first');
  expect(host.querySelector('img')?.src).toBe(png);
  await act(async () => host.querySelector('img')!.dispatchEvent(new Event('error')));
  expect(host.querySelector('svg')).toBeTruthy();
  expect(host.querySelector('img')).toBeNull();
});

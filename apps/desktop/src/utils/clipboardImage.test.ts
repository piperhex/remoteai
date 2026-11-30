// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { copyBrowserImage, saveBrowserImage } from '../../../../shared/clipboardImage';
import { writeBrowserClipboard } from '../../../../shared/remote-desktop/views/clipboardContent';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('rejects image clipboard access on HTTP without fetching any image', async () => {
  vi.stubGlobal('navigator', {});
  const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
  await expect(copyBrowserImage('data:image/png;base64,YQ==')).rejects.toThrow('clipboard-unavailable');
  expect(fetch).not.toHaveBeenCalled();
});

it('does not fetch an external image directly from a target service', async () => {
  const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
  await expect(saveBrowserImage('https://target-device.invalid/image.png')).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
});

it('copies remote text to the accessing HTTP device with a selection fallback', async () => {
  vi.stubGlobal('navigator', {});
  const copy = vi.fn(() => true);
  Object.defineProperty(document, 'execCommand', { configurable: true, value: copy });
  await writeBrowserClipboard({ format: 'text', text: 'remote text' });
  expect(copy).toHaveBeenCalledWith('copy');
});

it('never reports a remote image as copied when image clipboard access is missing', async () => {
  vi.stubGlobal('navigator', {});
  await expect(writeBrowserClipboard({ format: 'image', data: 'YQ==' }))
    .rejects.toThrow('client.clipboard.imageCopySaveInstead');
});

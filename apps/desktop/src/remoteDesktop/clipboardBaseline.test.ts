// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { readBrowserClipboardBaseline } from '../../../../shared/remote-desktop/views/clipboardContent';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

it.each(['prompt', 'denied'])('does not read or prompt for clipboard access when permission is %s', async state => {
  const readText = vi.fn();
  vi.stubGlobal('navigator', { permissions: { query: vi.fn().mockResolvedValue({ state }) },
    clipboard: { readText } });
  await expect(readBrowserClipboardBaseline()).resolves.toBeUndefined();
  expect(readText).not.toHaveBeenCalled();
});

it('records a baseline only with an existing grant and tolerates unsupported permissions', async () => {
  vi.stubGlobal('navigator', { permissions: { query: vi.fn().mockResolvedValue({ state: 'granted' }) },
    clipboard: { readText: vi.fn().mockResolvedValue('old local') } });
  await expect(readBrowserClipboardBaseline()).resolves.toEqual({ format: 'text', text: 'old local' });
  vi.stubGlobal('navigator', {});
  await expect(readBrowserClipboardBaseline()).resolves.toBeUndefined();
});

it('bounds waiting for the permission query without reading the clipboard', async () => {
  vi.useFakeTimers();
  const readText = vi.fn();
  let grant!: (value: { state: string }) => void;
  vi.stubGlobal('navigator', { permissions: { query: vi.fn(() => new Promise(resolve => { grant = resolve; })) },
    clipboard: { readText } });
  const baseline = readBrowserClipboardBaseline();
  await vi.advanceTimersByTimeAsync(250);
  await expect(baseline).resolves.toBeUndefined();
  grant({ state: 'granted' });
  await Promise.resolve();
  expect(readText).not.toHaveBeenCalled();
});

it('reads a granted native text item without requiring a paste-event DataTransfer', async () => {
  vi.stubGlobal('DataTransfer', undefined);
  vi.stubGlobal('navigator', { permissions: { query: vi.fn().mockResolvedValue({ state: 'granted' }) },
    clipboard: { read: vi.fn().mockResolvedValue([{ types: ['text/plain'],
      getType: vi.fn().mockResolvedValue({ text: async () => 'old rich clipboard' }) }]) } });
  await expect(readBrowserClipboardBaseline()).resolves.toEqual({ format: 'text', text: 'old rich clipboard' });
  expect(document.querySelector('dialog')).toBeNull();
});

it('does not open manual paste UI if a granted read is rejected', async () => {
  vi.stubGlobal('navigator', { permissions: { query: vi.fn().mockResolvedValue({ state: 'granted' }) },
    clipboard: { readText: vi.fn().mockRejectedValue(new Error('Denied')) } });
  await expect(readBrowserClipboardBaseline()).resolves.toBeUndefined();
  expect(document.querySelector('dialog')).toBeNull();
});

it('preserves a granted PNG baseline without a synthetic paste event', async () => {
  const png = new Blob(['image'], { type: 'image/png' });
  Object.defineProperty(png, 'arrayBuffer', { value: async () => new Uint8Array([137, 80, 78, 71]).buffer });
  vi.stubGlobal('DataTransfer', undefined);
  vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width: 1, height: 1, close: vi.fn() }));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(callback => callback(png));
  vi.stubGlobal('navigator', { permissions: { query: vi.fn().mockResolvedValue({ state: 'granted' }) },
    clipboard: { read: vi.fn().mockResolvedValue([{ types: ['image/png'],
      getType: vi.fn().mockResolvedValue(png) }]) } });
  await expect(readBrowserClipboardBaseline()).resolves.toEqual({ format: 'image', data: 'iVBORw==' });
  expect(document.querySelector('dialog')).toBeNull();
});

it('bounds a stalled clipboard read after permission was granted', async () => {
  vi.useFakeTimers();
  const readText = vi.fn(() => new Promise(() => {}));
  vi.stubGlobal('navigator', { permissions: { query: vi.fn().mockResolvedValue({ state: 'granted' }) },
    clipboard: { readText } });
  const baseline = readBrowserClipboardBaseline();
  await vi.advanceTimersByTimeAsync(250);
  await expect(baseline).resolves.toBeUndefined();
  expect(readText).toHaveBeenCalledOnce();
});

// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
const backend = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock('../../../../shared/platform/localBackend', () => ({ hostedFetch: backend.fetch }));
vi.mock('../../../../shared/localization/uiText', () => ({ uiText: (key: string) => key }));
import {
  chooseBrowserDreamSkinImage, chooseBrowserThreadPackage, importBrowserDreamSkinImage, importBrowserThreads,
  previewBrowserThreadImport, releaseBrowserFileSelection, saveBrowserThreadPackage,
} from './browserFileSelections';

const handles: string[] = [];
afterEach(() => {
  handles.forEach(releaseBrowserFileSelection); handles.length = 0;
  vi.restoreAllMocks(); backend.fetch.mockReset(); vi.useRealTimers();
});

function chooseFile(name: string) {
  vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (this: HTMLInputElement) {
    Object.defineProperty(this, 'files', { value: [new File(['fixture'], name)] });
    this.dispatchEvent(new Event('change'));
  });
}

function readBlob(blob: Blob): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

it('previews and imports the browser selection using bounded metadata and bytes, never a path', async () => {
  chooseFile('sessions.zip');
  const handle = (await chooseBrowserThreadPackage())!;
  handles.push(handle);
  expect(handle).toMatch(/^browser-file:/);
  backend.fetch.mockResolvedValue({ ok: true, json: async () => ({ completedCount: 1 }) });
  await previewBrowserThreadImport(handle, 'home-id');
  const [url, request] = backend.fetch.mock.calls[0];
  expect(url).toContain('/specialized/thread-preview');
  const bytes = await readBlob(request.body);
  const length = new DataView(bytes).getUint32(0);
  expect(JSON.parse(new TextDecoder().decode(bytes.slice(4, 4 + length)))).toEqual({ homeId: 'home-id' });
  expect(new TextDecoder().decode(bytes.slice(4 + length))).toBe('fixture');
  await expect(importBrowserThreads(handle, ['session'], 'home-id')).resolves.toEqual({ completedCount: 1 });
  expect(() => previewBrowserThreadImport(handle)).toThrow('fileTransferFailed');
});

it('releases cancelled selections and rejects native paths without sending a request', async () => {
  chooseFile('sessions.zip');
  const handle = (await chooseBrowserThreadPackage())!;
  releaseBrowserFileSelection(handle);
  expect(() => previewBrowserThreadImport(handle)).toThrow();
  expect(() => previewBrowserThreadImport('C:/client/sessions.zip')).toThrow();
  expect(backend.fetch).not.toHaveBeenCalled();
});

it('retains a DreamSkin selection for restart confirmation and clears it after success', async () => {
  chooseFile('主题.png');
  const selection = await chooseBrowserDreamSkinImage();
  if (selection.status !== 'selected') throw new Error('Expected selected fixture');
  handles.push(selection.path);
  const options = { name: '主题', appearance: 'auto', safeArea: 'auto', taskMode: 'auto' } as const;
  backend.fetch.mockResolvedValueOnce({ ok: false, status: 409 });
  await expect(importBrowserDreamSkinImage(selection.path, options, false)).rejects.toThrow('DREAM_SKIN_RESTART_REQUIRED');
  backend.fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ installed: true }) });
  await expect(importBrowserDreamSkinImage(selection.path, options, true)).resolves.toEqual({ installed: true });
  await expect(importBrowserDreamSkinImage(selection.path, options, true)).rejects.toThrow('fileTransferFailed');
});

it('expires browser selections without keeping a host temporary file', async () => {
  vi.useFakeTimers(); chooseFile('sessions.zip');
  const handle = (await chooseBrowserThreadPackage())!;
  await vi.advanceTimersByTimeAsync(30 * 60 * 1000);
  expect(() => previewBrowserThreadImport(handle)).toThrow();
  expect(backend.fetch).not.toHaveBeenCalled();
});

it('exports selected sessions through a native ticket download', async () => {
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  const result = { requestedCount: 1, completedCount: 1, skippedCount: 0, path: 'sessions.zip', message: 'fixture' };
  backend.fetch.mockResolvedValue({ ok: true, json: async () => ({ result,
    downloadPath: `/__codex_switch__/files/download/${'a'.repeat(64)}/file`, filename: 'sessions.zip' }) });
  expect(await saveBrowserThreadPackage(['session'], 'home-id')).toEqual(result);
  expect(JSON.parse(backend.fetch.mock.calls[0][1].body)).toEqual({ sessionIds: ['session'], homeId: 'home-id' });
  expect(click).toHaveBeenCalledOnce();
});

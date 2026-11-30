// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readClipboardData, readClipboardText } from '../../../../shared/clipboardPaste';

class PasteData {
  values = new Map<string, string>();
  files: File[] = [];
  items = { add: (file: File) => this.files.push(file) };
  getData(type: string) { return this.values.get(type) ?? ''; }
  setData(type: string, value: string) { this.values.set(type, value); }
}

beforeEach(() => {
  vi.stubGlobal('DataTransfer', PasteData);
  vi.stubGlobal('navigator', {});
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true, value() { this.setAttribute('open', ''); },
  });
});
afterEach(() => {
  window.dispatchEvent(new Event('pagehide'));
  document.body.innerHTML = '';
  vi.unstubAllGlobals(); vi.restoreAllMocks();
});

const field = () => document.querySelector('dialog textarea') as HTMLTextAreaElement;
function submit() {
  document.querySelector('dialog form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

it('opens an editable HTTP fallback and restores focus on cancellation without returning content', async () => {
  const button = document.createElement('button'); document.body.append(button); button.focus();
  const result = readClipboardText();
  expect(document.activeElement).toBe(field());
  document.querySelector<HTMLButtonElement>('dialog button[type=button]')!.click();
  expect(await result).toBeUndefined();
  expect(document.querySelector('dialog')).toBeNull();
  expect(document.activeElement).toBe(button);
});

it('accepts manually entered multiline text after clipboard permission is denied', async () => {
  vi.stubGlobal('navigator', { clipboard: { readText: vi.fn().mockRejectedValue(new Error('denied')) } });
  const result = readClipboardText();
  await Promise.resolve();
  field().value = 'line one\nline two'; field().dispatchEvent(new Event('input'));
  submit();
  expect(await result).toBe('line one\nline two');
});

it('snapshots real paste data before the browser clears the event payload', async () => {
  const result = readClipboardData({ rich: true });
  const data = new PasteData();
  data.setData('text/plain', 'caption'); data.setData('text/html', '<b>caption</b>');
  const file = new File(['png'], 'picture.png', { type: 'image/png' }); data.items.add(file);
  const paste = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(paste, 'clipboardData', { value: data }); field().dispatchEvent(paste);
  data.values.clear(); data.files.length = 0;
  submit();
  const received = await result;
  expect(received?.getData('text/plain')).toBe('caption');
  expect(received?.getData('text/html')).toBe('<b>caption</b>');
  expect(received?.files[0]).toBe(file);
  expect(paste.defaultPrevented).toBe(true);
});

it('does not open a dialog for background reads or a stale editor', async () => {
  await expect(readClipboardData({ manual: false })).rejects.toThrow('clipboard-read-unavailable');
  expect(await readClipboardData({ isCurrent: () => false })).toBeUndefined();
  expect(document.querySelector('dialog')).toBeNull();
});

it('discards confirmed paste when the original destination was closed', async () => {
  let current = true;
  const result = readClipboardText({ isCurrent: () => current });
  field().value = 'stale text'; field().dispatchEvent(new Event('input')); current = false; submit();
  expect(await result).toBeUndefined();
});

it('reads the available browser API without a manual dialog', async () => {
  const readText = vi.fn().mockResolvedValue('device clipboard');
  vi.stubGlobal('navigator', { clipboard: { readText } });
  expect(await readClipboardText()).toBe('device clipboard');
  expect(document.querySelector('dialog')).toBeNull();
});

it('discards an API read when the original account or editor closes during a permission prompt', async () => {
  let current = true;
  let complete!: (text: string) => void;
  vi.stubGlobal('navigator', { clipboard: { readText: () => new Promise<string>(resolve => { complete = resolve; }) } });
  const result = readClipboardText({ isCurrent: () => current });
  current = false; complete('expired import');
  expect(await result).toBeUndefined();
});

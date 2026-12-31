// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { bindCanvas, InputQueue, position } from '../../../../../shared/android-display/input';
import { androidClient, type AndroidClient, type DisplayRequest } from '../../../../../shared/android-display/protocol';

function fixture() {
  const ime = document.createElement('textarea');
  const canvas = document.createElement('canvas');
  document.body.append(ime, canvas);
  const calls: DisplayRequest[] = [];
  const client = androidClient((async (request: DisplayRequest) => { calls.push(request); }) as AndroidClient['call']);
  const notice = vi.fn();
  const attach = (binding: string, computer = false) =>
    bindCanvas(canvas, new InputQueue(client, { id: 'display', binding }, vi.fn(), notice), ime, { computer });
  const compose = (data: string) => ime.dispatchEvent(new CompositionEvent('compositionend', { data }));
  const start = () => {
    ime.focus();
    ime.dispatchEvent(new CompositionEvent('compositionstart'));
  };
  return { ime, canvas, calls, attach, start, compose, notice };
}

it('keeps Windows Pinyin and candidate keys local and forwards one commit after selection', async () => {
  const { ime, canvas, calls, attach, start, compose } = fixture();
  const unbind = attach('source', true);
  const key = (key: string, keyCode: number) => {
    const options = { key, keyCode, cancelable: true, bubbles: true };
    return ime.dispatchEvent(new KeyboardEvent('keydown', options));
  };
  try {
    canvas.tabIndex = 0;
    canvas.focus();
    expect(document.activeElement).toBe(ime);
    expect(key('b', 229)).toBe(true);
    start();
    ime.value = 'beijing';
    ime.dispatchEvent(new InputEvent('input', { isComposing: true, inputType: 'insertCompositionText' }));
    for (const name of [' ', 'Enter', 'ArrowDown', 'Escape', 'Backspace', '1']) expect(key(name, 0)).toBe(true);
    expect(calls).toEqual([]);
    ime.value = '北京';
    ime.dispatchEvent(new InputEvent('input', { inputType: 'insertText' }));
    compose('北京');
    ime.dispatchEvent(new InputEvent('input', { inputType: 'insertFromComposition', data: '北京' }));
    ime.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter' }));
    expect(ime.value).toBe('');
    start();
    compose('');
    start();
    ime.blur();
    compose('cancelled');
    await Promise.resolve();
    expect(calls).toEqual([
      { action: 'input', id: 'display', binding: 'source', sequence: 1, events: [{ kind: 'commit', text: '北京' }] },
    ]);
  } finally { unbind(); ime.remove(); canvas.remove(); }
});

it('commits printable characters and explicit paste, keeping shortcuts and editing keys on Android', async () => {
  const { ime, canvas, calls, attach, notice } = fixture();
  const release = attach('computer', true);
  const press = (key: string, ctrlKey = false) => {
    const options = { key, ctrlKey, cancelable: true };
    const allowed = ime.dispatchEvent(new KeyboardEvent('keydown', options));
    ime.dispatchEvent(new KeyboardEvent('keyup', options));
    return allowed;
  };
  const insert = (value: string) => {
    ime.value = value;
    ime.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: value }));
  };
  try {
    ime.focus();
    expect(press('A')).toBe(true);
    insert('A');
    expect(press('a', true)).toBe(false);
    expect(press('v', true)).toBe(true);
    const paste = new Event('paste', { cancelable: true });
    const getData = vi.fn(() => '你好🚲');
    Object.defineProperty(paste, 'clipboardData', { value: { getData } });
    expect(ime.dispatchEvent(paste)).toBe(false);
    expect(getData).toHaveBeenCalledWith('text/plain');
    expect(press('Backspace')).toBe(false);
    insert('🙂'.repeat(1025));
    expect(notice).toHaveBeenCalledWith('inputTooLong');
    expect(ime.value).toBe('');
    await vi.waitFor(() => expect(calls).toHaveLength(4));
    expect(calls.map(call => call.action === 'input' && call.events)).toEqual([
      [{ kind: 'commit', text: 'A' }],
      [true, false].map(down => ({ kind: 'key', code: 29, down, meta: 4096 })),
      [{ kind: 'commit', text: '你好🚲' }],
      [true, false].map(down => ({ kind: 'key', code: 67, down, meta: 0 })),
    ]);
  } finally { release(); ime.remove(); canvas.remove(); }
});

it('releases an Android shortcut when Ctrl is lifted first without typing an extra letter', async () => {
  const { ime, canvas, calls, attach } = fixture();
  const release = attach('computer', true);
  try {
    ime.focus();
    ime.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true }));
    ime.dispatchEvent(new KeyboardEvent('keyup', { key: 'Control' }));
    ime.dispatchEvent(new KeyboardEvent('keyup', { key: 'a' }));
    ime.blur();
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect(calls.flatMap(call => call.action === 'input' ? call.events : [])).toEqual([
      { kind: 'key', code: 29, down: true, meta: 4096 },
      { kind: 'key', code: 29, down: false, meta: 0 },
    ]);
  } finally { release(); ime.remove(); canvas.remove(); }
});

it('cancels an unfinished word before moving the Android cursor to a different field', () => {
  const { ime, canvas, calls, attach, start, compose } = fixture();
  const release = attach('computer', true);
  canvas.setPointerCapture = vi.fn();
  try {
    start();
    ime.value = 'beijing';
    canvas.dispatchEvent(new MouseEvent('pointerdown', { button: 0, clientX: 12, clientY: 8 }));
    compose('北京');
    expect(ime.value).toBe('');
    expect(ime.dataset.composing).toBeUndefined();
    expect(document.activeElement).toBe(ime);
    expect(calls).toMatchObject([{ action: 'input', events: [{ kind: 'touch', action: 0 }] }]);
  } finally { release(); ime.remove(); canvas.remove(); }
});

const refusals = ['client.androidDisplay.inputUnavailable', 'Error: client.androidDisplay.inputUnavailable'];
it.each(refusals)('recovers from %s, coalesces consecutive edits and never retries a commit', async reason => {
  const requests: DisplayRequest[] = [];
  const client = androidClient((async (req: DisplayRequest) => {
    requests.push(req);
    if (requests.length === 1) throw new Error(reason);
  }) as AndroidClient['call']);
  const fail = vi.fn();
  const notice = vi.fn();
  const queue = new InputQueue(client, { id: 'display', binding: 'test' }, fail, notice);
  queue.send({ kind: 'commit', text: 'first' });
  queue.back();
  queue.send({ kind: 'commit', text: '北' });
  queue.send({ kind: 'commit', text: '京' });
  await vi.waitFor(() => expect(notice).toHaveBeenCalledTimes(2));
  expect(notice.mock.calls).toEqual([['inputUnavailable'], []]);
  expect(fail).not.toHaveBeenCalled();
  expect(requests).toMatchObject([
    { sequence: 1, events: [{ kind: 'commit', text: 'first' }] },
    { sequence: 2, events: [{ kind: 'key', down: true }, { kind: 'key', down: false }] },
    { sequence: 3, events: [{ kind: 'commit', text: '北京' }] },
  ]);
  queue.stop();
});

it('shows an unconfirmed edit once and preserves controls and fresh input after a tap', async () => {
  const requests: DisplayRequest[] = [];
  const client = androidClient((async (request: DisplayRequest) => {
    requests.push(request);
    return requests.length === 1 ? { editUnconfirmed: true } : null;
  }) as AndroidClient['call']);
  const fail = vi.fn();
  const notice = vi.fn();
  const queue = new InputQueue(client, { id: 'display', binding: 'view' }, fail, notice);
  queue.send({ kind: 'commit', text: 'first' });
  queue.send({ kind: 'commit', text: 'queued' });
  queue.back();
  queue.send({ kind: 'commit', text: 'still queued' });
  const point = { x: 10, y: 10, width: 100, height: 100 };
  queue.send({ kind: 'touch', action: 0, ...point });
  queue.send({ kind: 'touch', action: 1, ...point });
  queue.send({ kind: 'commit', text: 'new field' });
  await vi.waitFor(() => expect(notice.mock.calls).toEqual([['editUnconfirmed'], []]));
  expect(fail).not.toHaveBeenCalled();
  expect(requests).toMatchObject([
    { sequence: 1, events: [{ kind: 'commit', text: 'first' }] },
    { sequence: 2, events: [{ kind: 'key', down: true }, { kind: 'key', down: false },
      { kind: 'touch', action: 0 }, { kind: 'touch', action: 1 }] },
    { sequence: 3, events: [{ kind: 'commit', text: 'new field' }] },
  ]);
  queue.stop();
});

it('finishes composing only in the active input surface and drops late composition on transfer', async () => {
  const { ime, canvas, calls, attach, start, compose } = fixture();
  try {
    const release = attach('source');
    start();
    ime.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
    compose('测试');
    await Promise.resolve();
    start();
    window.dispatchEvent(new Event('blur'));
    compose('late');
    start();
    release();
    const unbind = attach('new-target');
    ime.focus();
    compose('cancelled');
    start();
    compose('输入');
    unbind();
    expect(calls).toEqual([
      { action: 'input', id: 'display', binding: 'source', sequence: 1, events: [{ kind: 'text', text: '测试' }] },
      { action: 'input', id: 'display', binding: 'new-target', sequence: 1, events: [{ kind: 'text', text: '输入' }] },
    ]);
    expect(ime.value).toBe('');
    expect(document.activeElement).not.toBe(ime);
  } finally { ime.remove(); canvas.remove(); }
});

it('maps against the destination canvas after monitor and aspect ratio changes', () => {
  const canvas = document.createElement('canvas');
  canvas.width = 720;
  canvas.height = 1280;
  const rect = vi.spyOn(canvas, 'getBoundingClientRect');
  rect.mockReturnValue(new DOMRect(200, 12, 360, 640));
  expect(position(canvas, { clientX: 380, clientY: 332 })).toMatchObject({ x: 360, y: 640 });
  canvas.width = 1280;
  canvas.height = 720;
  rect.mockReturnValue(new DOMRect(0, 50, 960, 540));
  expect(position(canvas, { clientX: 480, clientY: 320 })).toEqual({ x: 640, y: 360, width: 1280, height: 720 });
});

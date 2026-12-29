// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { bindCanvas, InputQueue } from '../../../../../shared/android-display/input';
import { BACK, DEFAULT_KEYMAP, loadKeymap, MIDDLE, RIGHT, saveKeymap, type Keymap, type Mapping }
  from '../../../../../shared/android-display/keymap';
import { androidClient, type AndroidClient, type Control, type DisplayRequest }
  from '../../../../../shared/android-display/protocol';

const pair = (code: number, meta = 0) => [true, false].map(down => ({ kind: 'key', down, code, meta }));
const flush = () => vi.advanceTimersByTimeAsync(250);
const location = { x: .25, y: .75 };
const tap = { source: 'KeyW', target: location };
const confirm = { source: 'KeyQ', target: 66 };
const disposers: Array<() => void> = [];

function fixture(bindings: Mapping[] = DEFAULT_KEYMAP.bindings, computer = false) {
  const canvas = document.createElement('canvas');
  canvas.width = 720;
  canvas.height = 1280;
  canvas.setPointerCapture = vi.fn();
  const ime = document.createElement('textarea');
  document.body.append(ime, canvas);
  const events: Control[] = [];
  const call = async (request: DisplayRequest) => {
    if (request.action !== 'input') throw Error('Unexpected command');
    events.push(...request.events);
  };
  const queue = new InputQueue(androidClient(call as AndroidClient['call']), { id: 'app', binding: 'live' }, vi.fn());
  const map: Keymap = { enabled: true, bindings };
  const unbind = bindCanvas(canvas, queue, ime, { computer, keymap: () => map });
  disposers.push(() => { unbind(); canvas.remove(); ime.remove(); });
  const pointer = (type: string, button: number, pointerType = 'mouse') => {
    const event = new MouseEvent(type, { button, cancelable: true });
    return canvas.dispatchEvent(Object.assign(event, { pointerId: 7, pointerType }));
  };
  const key = (code: string, down: boolean, options: KeyboardEventInit = {}) =>
    ime.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', {
      code, key: code.replace(/^Key/, '').toLowerCase(), cancelable: true, ...options,
    }));
  return { canvas, ime, pointer, key, events, map, unbind };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  disposers.splice(0).forEach(stop => stop());
  localStorage.clear();
  vi.useRealTimers();
});

it('sends Back exactly once on middle down, never from the context menu or an auxiliary click', async () => {
  const { pointer, events, unbind } = fixture();
  expect(pointer('pointerdown', 2)).toBe(false);
  expect(pointer('contextmenu', 2)).toBe(false);
  pointer('pointerup', 2);
  pointer('pointerdown', 1, 'pen');
  await flush();
  expect(events).toEqual([]);
  expect(pointer('pointerdown', 1)).toBe(false);
  await flush();
  expect(events).toEqual(pair(BACK));
  pointer('pointerup', 1);
  expect(pointer('auxclick', 1)).toBe(false);
  unbind();
  pointer('pointerdown', 1);
  await flush();
  expect(events).toEqual(pair(BACK));
});

it('finishes a pinch before Back, then accepts plain scrolling', async () => {
  const { canvas, pointer, events } = fixture();
  canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, ctrlKey: true }));
  pointer('pointerdown', 1);
  pointer('pointerup', 1);
  canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: 100 }));
  await flush();
  expect(events.map(e => e.kind === 'pinch' ? e.action : e.kind)).toEqual([0, 2, 1, 'key', 'key', 'scroll']);
});

it('focuses the app for subsequent keystrokes only when the mouse button has an action', async () => {
  const { pointer, ime, events } = fixture();
  const search = document.createElement('input');
  document.body.append(search);
  try {
    search.focus();
    pointer('pointerdown', 2);
    pointer('pointerup', 2);
    expect(document.activeElement).toBe(search);
    pointer('pointerdown', 1);
    pointer('pointerup', 1);
    expect(document.activeElement).toBe(ime);
    await flush();
    expect(events).toEqual(pair(BACK));
  } finally { search.remove(); }
});

it('distinguishes keypad, top-row and punctuation keys and preserves modified shortcuts', async () => {
  const { key, events } = fixture([
    { source: 'Numpad1', target: 19 }, { source: 'Digit1', target: 20 }, { source: 'Comma', target: 23 },
  ]);
  for (const [code, text] of [['Numpad1', '1'], ['Digit1', '1'], ['Comma', ',']]) {
    key(code, true, { key: text });
    key(code, false, { key: text });
  }
  key('Digit1', true, { key: '1', ctrlKey: true });
  key('Digit1', false, { key: '1' });
  await flush();
  expect(events).toEqual([...pair(19), ...pair(20), ...pair(23), ...pair(8, 4096).slice(0, 1), ...pair(8).slice(1)]);
});

it('holds through key repeat and releases the original point after resize or remapping', async () => {
  const { canvas, key, events, map } = fixture([tap]);
  expect(key('KeyW', true)).toBe(false);
  key('KeyW', true, { repeat: true });
  await flush();
  const point = { kind: 'touch', x: 180, y: 960, width: 720, height: 1280 };
  expect(events).toEqual([{ ...point, action: 0 }]);
  canvas.width = 1280;
  canvas.height = 720;
  map.bindings = [{ source: 'KeyW', target: { x: 1, y: 0 } }];
  key('KeyW', false, { shiftKey: true });
  key('KeyW', true);
  window.dispatchEvent(new Event('blur'));
  key('KeyW', false);
  await flush();
  expect(events.slice(1)).toEqual([{ ...point, action: 1 }, ...[0, 1].map(action => ({
    kind: 'touch', action, x: 1279, y: 0, width: 1280, height: 720,
  }))]);
});

it('never mixes drags, wheel gestures or a second held point into a mapped touch', async () => {
  const { canvas, pointer, key, events } = fixture([tap, { source: 'KeyQ', target: { x: .75, y: .3 } }]);
  key('KeyW', true);
  pointer('pointerdown', 0);
  key('KeyQ', true);
  canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, ctrlKey: true }));
  pointer('pointerup', 0);
  key('KeyQ', false);
  await flush();
  expect(events).toMatchObject([{ kind: 'touch', action: 0, x: 180 }]);
  key('KeyW', false);
  pointer('pointerdown', 0);
  key('KeyW', true);
  key('KeyW', false);
  pointer('pointerup', 0);
  await flush();
  expect(events.map(e => e.kind === 'touch' && e.action)).toEqual([0, 1, 0, 1]);
});

it('handles right-button opt-in, lost capture, custom middle and pausing without changing saved bindings', async () => {
  const { pointer, events, map } = fixture([{ source: RIGHT, target: location }, { source: MIDDLE, target: 66 }]);
  pointer('pointerdown', 2);
  pointer('contextmenu', 2);
  pointer('lostpointercapture', 2);
  pointer('pointerup', 2);
  pointer('pointerdown', 1);
  pointer('pointercancel', 1);
  map.enabled = false;
  pointer('pointerdown', 2);
  pointer('pointerup', 2);
  pointer('pointerdown', 1);
  pointer('pointerup', 1);
  await flush();
  expect(events).toMatchObject([{ kind: 'touch', action: 0 }, { kind: 'touch', action: 1 },
    ...pair(66), ...pair(BACK)]);
});

it('reserves composition, shortcuts and unmapped typing while using mapped keys with the computer IME', async () => {
  const { ime, key, events } = fixture([confirm], true);
  ime.focus();
  expect(key('KeyQ', true, { isComposing: true })).toBe(true);
  expect(key('KeyQ', true, { keyCode: 229 })).toBe(true);
  expect(key('KeyA', true)).toBe(true);
  expect(events).toEqual([]);
  key('KeyQ', true, { ctrlKey: true });
  key('KeyQ', false, { ctrlKey: true });
  expect(key('KeyQ', true)).toBe(false);
  key('KeyQ', true, { repeat: true });
  ime.blur();
  key('KeyQ', false);
  await flush();
  expect(events).toEqual([...pair(45, 4096), ...pair(66)]);
});

it('releases a shared Android key only when its last trigger is lifted', async () => {
  const { key, pointer, events } = fixture([confirm, { source: RIGHT, target: 66 }]);
  key('KeyQ', true);
  pointer('pointerdown', 2);
  key('KeyQ', false);
  await flush();
  expect(events).toEqual(pair(66).slice(0, 1));
  pointer('pointerup', 2);
  await flush();
  expect(events).toEqual(pair(66));
});

it('keeps an overlapping physical Enter held until both the trigger and Enter are up', async () => {
  const { key, events } = fixture([confirm]);
  const enter = (down: boolean) => key('Enter', down, { key: 'Enter' });
  enter(true);
  key('KeyQ', true);
  enter(false);
  await flush();
  expect(events).toEqual(pair(66).slice(0, 1));
  key('KeyQ', false);
  key('KeyQ', true);
  enter(true);
  key('KeyQ', false);
  window.dispatchEvent(new Event('blur'));
  await flush();
  expect(events).toEqual([...pair(66), ...pair(66)]);
});

it('preserves empty and paused per-app settings and rejects corrupted or global actions', () => {
  const first = { enabled: false, bindings: [tap, confirm] };
  const second = { enabled: true, bindings: [] };
  expect(saveKeymap('phone/a', first)).toBe(true);
  expect(saveKeymap('phone/b', second)).toBe(true);
  expect(loadKeymap('phone/a')).toEqual(first);
  expect(loadKeymap('phone/b')).toEqual(second);
  expect(loadKeymap('other/a')).toEqual(DEFAULT_KEYMAP);
  for (const bindings of [[tap, tap], [null], [{ ...tap, source: 'Tab' }], [{ ...tap, target: 3 }],
    [{ ...tap, target: { x: -1, y: 0 } }], [{ ...tap, target: { x: 1, y: '1' } }]]) {
    localStorage.setItem('remoteai.android-display.bad', JSON.stringify({ enabled: true, bindings }));
    expect(loadKeymap('bad')).toEqual(DEFAULT_KEYMAP);
  }
});

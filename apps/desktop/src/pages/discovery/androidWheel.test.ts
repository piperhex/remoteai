// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { bindCanvas, InputQueue } from '../../../../../shared/android-display/input';
import { androidClient, type AndroidClient, type Control, type DisplayRequest }
  from '../../../../../shared/android-display/protocol';

type Pinch = Extract<Control, { kind: 'pinch' }>;

function setup(pinch = true, delay?: Promise<void>, dpi = 300) {
  const canvas = document.createElement('canvas');
  canvas.width = 720;
  canvas.height = 1280;
  canvas.getBoundingClientRect = () => new DOMRect(100, 50, 360, 640);
  canvas.setPointerCapture = vi.fn();
  const inputs: Extract<DisplayRequest, { action: 'input' }>[] = [];
  const call = async (request: DisplayRequest) => {
    if (request.action !== 'input') throw Error('Unexpected command');
    inputs.push(request);
    if (inputs.length === 1) await delay;
  };
  const queue = new InputQueue(androidClient(call as AndroidClient['call']), { id: 'app', binding: 'live' }, vi.fn());
  const stop = bindCanvas(canvas, queue, null, { pinch, dpi });
  const wheel = (deltaY: number, options?: WheelEventInit) => {
    const event = new WheelEvent('wheel', { cancelable: true, clientX: 250, clientY: 370, deltaY, ...options });
    canvas.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  };
  const pointer = (type: string) => canvas.dispatchEvent(Object.assign(new MouseEvent(type), { pointerId: 7 }));
  const events = () => inputs.flatMap(input => input.events);
  const touches = () => events().filter((event): event is Pinch => event.kind === 'pinch');
  return { canvas, wheel, stop, events, touches, inputs, pointer };
}

const span = (event: Pinch) => Math.hypot(event.x2 - event.x, event.y2 - event.y);
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it('scrolls the Android app without Ctrl and preserves both wheel axes', async () => {
  const { wheel, events, stop } = setup();
  try {
    wheel(100);
    wheel(-100, { deltaX: 50 });
    wheel(0, { deltaX: -50 });
    await vi.advanceTimersByTimeAsync(250);
    expect(events()).toEqual([
      expect.objectContaining({ kind: 'scroll', x: 300, y: 640, dy: -2048 }),
      expect.objectContaining({ kind: 'scroll', dx: -1024, dy: 2048 }),
      expect.objectContaining({ kind: 'scroll', dx: 1024 }),
    ]);
  } finally { stop(); }
});

it('lifts both fingers before the next plain wheel event and cancels pending zoom frames', async () => {
  const { wheel, events, stop } = setup();
  try {
    wheel(-100, { ctrlKey: true });
    wheel(100);
    await vi.advanceTimersByTimeAsync(250);
    expect(events().map(event => event.kind === 'pinch' ? event.action : event.kind)).toEqual([0, 2, 1, 'scroll']);
    expect(events().at(-1)).toMatchObject({ dy: -2048 });
  } finally { stop(); }
});

it.each([[-100, 0], [3, 1], [-1, 2]])('pinches at the cursor for Ctrl+wheel %i in mode %i', async (delta, mode) => {
  const { wheel, touches, events, stop } = setup();
  try {
    wheel(delta, { ctrlKey: true, deltaMode: mode });
    await vi.advanceTimersByTimeAsync(250);
    const frames = touches();
    expect(frames).toEqual(events());
    expect(frames.length).toBeGreaterThanOrEqual(4);
    expect(frames[0].action).toBe(0);
    expect(frames.slice(1, -1).every(event => event.action === 2)).toBe(true);
    expect(frames.at(-1)).toEqual({ ...frames.at(-2), action: 1 });
    for (const frame of frames) {
      expect([frame.x + frame.x2, frame.y + frame.y2]).toEqual([600, 1280]);
    }
    expect(Math.sign(span(frames.at(-1)!) - span(frames[1]))).toBe(-Math.sign(delta));
  } finally { stop(); }
});

it('preserves two distinct move frames across a slow link and keeps corner gestures on the screen', async () => {
  let finish!: () => void;
  const { wheel, touches, inputs, stop } = setup(true, new Promise(resolve => { finish = resolve; }));
  try {
    for (let i = 0; i < 20; i++) {
      wheel(-4, { ctrlKey: true, clientX: 459, clientY: 689 });
      await vi.advanceTimersByTimeAsync(5);
    }
    await vi.advanceTimersByTimeAsync(250);
    expect(inputs).toHaveLength(1);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(inputs[0].events).toHaveLength(2);
    expect(touches().map(input => input.action)).toEqual([0, 2, 2, 2, 1]);
    expect(inputs.map(request => request.sequence)).toEqual([1, 2, 3]);
    expect(span(touches()[2])).toBeGreaterThan(span(touches()[1]));
    for (const { x, y, x2, y2, width, height } of touches()) {
      expect([x, x2].every(pixel => pixel >= 0 && pixel < width)).toBe(true);
      expect([y, y2].every(pixel => pixel >= 0 && pixel < height)).toBe(true);
    }
  } finally { stop(); }
});

it.each([300, 420, 640])('keeps both contacts above the Android scale threshold at %i dpi', async dpi => {
  const { canvas, wheel, touches, stop } = setup(true, undefined, dpi);
  try {
    for (const landscape of [false, true]) {
      canvas.width = landscape ? 1280 : 720;
      canvas.height = landscape ? 720 : 1280;
      for (const delta of [100, -100]) {
        const start = touches().length;
        wheel(delta, { ctrlKey: true, clientX: 280, clientY: 370 });
        await vi.advanceTimersByTimeAsync(250);
        const frames = touches().slice(start);
        expect(frames.length).toBeGreaterThan(3);
        for (const frame of frames) {
          expect(span(frame) * 25.4 / dpi).toBeGreaterThanOrEqual(27);
          expect([frame.x + frame.x2, frame.y + frame.y2]).toEqual([canvas.width, canvas.height]);
        }
        expect(Math.sign(span(frames.at(-1)!) - span(frames[1]))).toBe(-Math.sign(delta));
      }
    }
  } finally { stop(); }
});

it('separates pinching from a drag, ends on blur and cancels timers on a tab change', async () => {
  const { wheel, pointer, events, stop } = setup();
  try {
    wheel(-100, { ctrlKey: true });
    pointer('pointerdown');
    wheel(100, { ctrlKey: true });
    pointer('pointerup');
    wheel(100, { ctrlKey: true });
    window.dispatchEvent(new Event('blur'));
    await vi.advanceTimersByTimeAsync(300);
    expect(events().map(event => [event.kind, 'action' in event && event.action])).toEqual([
      ['pinch', 0], ['pinch', 2], ['pinch', 1], ['touch', 0], ['touch', 1],
      ['pinch', 0], ['pinch', 2], ['pinch', 1],
    ]);
    wheel(-100, { ctrlKey: true });
    stop();
    const count = events().length;
    await vi.advanceTimersByTimeAsync(300);
    expect(events()).toHaveLength(count);
    expect(vi.getTimerCount()).toBe(0);
  } finally { stop(); }
});

it.each([true, false])('keeps legacy hosts on the scroll protocol with ctrlKey=%s', async ctrlKey => {
  const { wheel, events, stop } = setup(false);
  try {
    wheel(-100, { ctrlKey });
    await vi.advanceTimersByTimeAsync(250);
    expect(events()).toEqual([{ kind: 'scroll', x: 300, y: 640, width: 720, height: 1280, dx: -0, dy: 2048 }]);
  } finally { stop(); }
});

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
  const attach = (binding: string) =>
    bindCanvas(canvas, new InputQueue(client, { id: 'display', binding }, vi.fn()), ime);
  const compose = (data: string) => ime.dispatchEvent(new CompositionEvent('compositionend', { data }));
  const start = () => {
    ime.focus();
    ime.dispatchEvent(new CompositionEvent('compositionstart'));
  };
  return { ime, canvas, calls, attach, start, compose };
}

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

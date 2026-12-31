// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ResizeHandles } from '../../../../../shared/android-display/ResizeHandles';
import type { Size } from '../../../../../shared/android-display/protocol';

const initial = { width: 720, height: 1280 };
const apply = vi.fn();
let root: Root;
let host: HTMLElement;
let handle: HTMLElement;
let render: (size?: Size, disabled?: boolean) => Promise<void>;

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  apply.mockClear();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  function Probe({ size, disabled }: { size: Size; disabled: boolean }) {
    const [preview, setPreview] = useState<Size>();
    return <ResizeHandles resolution={size} preview={preview} setPreview={setPreview} disabled={disabled}
      apply={apply} />;
  }
  render = async (size = initial, disabled = false) => {
    await act(async () => root.render(<Probe size={size} disabled={disabled} />));
  };
  await render();
  handle = host.querySelector<HTMLElement>('[data-resize=right]')!;
  handle.parentElement!.getBoundingClientRect = () => new DOMRect(20, 40, 360, 640);
  let captured: number | undefined;
  handle.setPointerCapture = id => { captured = id; };
  handle.hasPointerCapture = id => captured === id;
  handle.releasePointerCapture = () => { captured = undefined; };
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function pointer(type: string, x: number, id = 1) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 100 });
  Object.assign(event, { pointerId: id, isPrimary: id === 1 });
  handle.dispatchEvent(event);
}

it('uses the initial scale and the final release even when moves are skipped', async () => {
  await act(async () => {
    pointer('pointerdown', 380);
    pointer('pointermove', 400);
    pointer('pointerup', 900, 2);
    pointer('lostpointercapture', 900, 2);
  });
  expect(handle.getAttribute('aria-valuenow')).toBe('760');
  expect(apply).not.toHaveBeenCalled();
  handle.parentElement!.getBoundingClientRect = () => new DOMRect(20, 40, 380, 640);
  await act(async () => pointer('pointerup', 428));
  expect(apply).toHaveBeenCalledExactlyOnceWith({ width: 816, height: 1280 });
  expect(handle.hasPointerCapture(1)).toBe(false);
});

it('cancels on lost capture, a new host resolution or a window handoff', async () => {
  for (const end of ['capture', 'resize', 'handoff']) {
    await render();
    await act(async () => pointer('pointerdown', 380));
    if (end === 'capture') await act(async () => pointer('lostpointercapture', 360));
    if (end === 'resize') await render({ width: 1280, height: 720 });
    if (end === 'handoff') await render(initial, true);
    expect(handle.hasPointerCapture(1)).toBe(false);
    expect(host.querySelector('[data-dragging=true]')).toBeNull();
    await act(async () => pointer('pointerup', 500));
  }
  expect(apply).not.toHaveBeenCalled();
});

it('ignores clicks, secondary pointers, disabled handles and a return to the start', async () => {
  await act(async () => {
    pointer('pointerdown', 380);
    pointer('pointerup', 380);
    pointer('pointerdown', 380, 2);
    pointer('pointerup', 500, 2);
    pointer('pointerdown', 380);
    pointer('pointermove', 540);
    pointer('pointerup', 380);
  });
  await render(initial, true);
  await act(async () => {
    pointer('pointerdown', 380);
    pointer('pointerup', 400);
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
  });
  expect(apply).not.toHaveBeenCalled();
});

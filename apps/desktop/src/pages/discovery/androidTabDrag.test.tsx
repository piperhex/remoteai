// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { androidClient } from '../../../../../shared/android-display/protocol';
import { BrowserDriver } from '../../../../../shared/android-display/windows/browser';
import { WorkspaceHub } from '../../../../../shared/android-display/windows/hub';
import type { UserAction } from '../../../../../shared/android-display/windows/types';
import { useTabDrag } from '../../../../../shared/android-display/windows/useTabDrag';

let host: HTMLDivElement;
let root: Root;
let button: HTMLButtonElement;
let frame: FrameRequestCallback | undefined;
let render: (token?: string) => Promise<void>;
const send = vi.fn<(action: UserAction) => Promise<void>>();
const press = vi.fn();

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frame = callback; return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => { frame = undefined; });
  send.mockReset().mockResolvedValue(undefined);
  press.mockReset();
  const port = new WorkspaceHub('test', androidClient(vi.fn()), new BrowserDriver('/', vi.fn()));
  port.act = send;
  function Probe({ token }: { token?: string }) {
    const drag = useTabDrag(port, token);
    return <div role="tablist" onPointerDown={press}>
      {['a', 'b'].map(id => <div key={id} data-path={id} data-tab-id={id} data-overflow-tab="">
        <button role="tab" onPointerDown={e => drag.start(id, e)}>{id}</button>
      </div>)}
    </div>;
  }
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  render = async token => { await act(async () => root.render(<Probe token={token} />)); };
  await render();
  const strip = host.querySelector<HTMLElement>('[role=tablist]')!;
  strip.getBoundingClientRect = () => new DOMRect(0, 0, 240, 32);
  strip.querySelectorAll<HTMLElement>('[data-tab-id]').forEach((tab, index) => {
    tab.getBoundingClientRect = () => new DOMRect(index * 100, 0, 100, 32);
    tab.getAnimations = () => [];
  });
  button = host.querySelector('button')!;
  let captured = false;
  button.setPointerCapture = () => { captured = true; };
  button.hasPointerCapture = () => captured;
  button.releasePointerCapture = () => { captured = false; };
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function pointer(type: string, x: number, y = 12, pointerType = 'mouse') {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
  Object.assign(event, { pointerId: 1, isPrimary: true, pointerType });
  button.dispatchEvent(event);
}

it('commits the release slot even if the browser coalesces every intermediate move', async () => {
  await act(async () => {
    pointer('pointerdown', 35);
    pointer('pointerup', 145);
  });
  expect(press).not.toHaveBeenCalled();
  expect(button.hasPointerCapture(1)).toBe(false);
  expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    kind: 'drag', id: 'a', drop: true, point: expect.objectContaining({ slot: 2, grab: { x: 35, y: 12 } }),
  }));
});

it('keeps sorting local and clears the preview on Escape before a late pointer release', async () => {
  await act(async () => {
    pointer('pointerdown', 10, 12, 'touch');
    pointer('pointermove', 95, 12, 'touch');
    frame!(0);
  });
  expect(press).toHaveBeenCalledOnce();
  expect(button.parentElement!.style.transform).toBe('translateX(85px)');
  expect(host.querySelector('[data-tab-displaced]')).not.toBeNull();
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    pointer('pointerup', 140, 90, 'touch');
  });
  expect(send).not.toHaveBeenCalled();
  expect(button.parentElement!.style.transform).toBe('');
  expect(host.querySelector('[data-tab-displaced], [data-tab-dragging]')).toBeNull();
});

it('returns focus to the player on cancel unless the user has already focused another control', async () => {
  const player = host.appendChild(document.createElement('canvas'));
  player.tabIndex = 0;
  const search = host.appendChild(document.createElement('input'));
  for (const change of [false, true]) {
    player.focus();
    await act(async () => {
      pointer('pointerdown', 20);
      button.focus();
      pointer('pointermove', 90);
      frame!(0);
      if (change) search.focus();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      pointer('pointerup', 110);
    });
    expect(document.activeElement).toBe(change ? search : player);
  }
  expect(send).not.toHaveBeenCalled();
});

it('restores the input after a focused preview retires the gesture during a layout update', async () => {
  const input = host.appendChild(document.createElement('textarea'));
  input.focus();
  await act(async () => {
    pointer('pointerdown', 18);
    button.focus();
    pointer('pointermove', 40, 170);
    frame!(0);
  });
  const [drag] = send.mock.calls[0];
  if (drag.kind !== 'drag') throw Error('Expected a tear-off');
  await render(drag.token);
  expect(document.activeElement).toBe(button);
  await render();
  expect(document.activeElement).toBe(input);
  expect(button.hasPointerCapture(1)).toBe(false);
  await act(async () => pointer('pointerup', 50, 180));
  expect(send).toHaveBeenCalledOnce();
});

it('sends only the final release after a slow window creation', async () => {
  let finish!: () => void;
  send.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await act(async () => {
    pointer('pointerdown', 10);
    pointer('pointermove', 20, 120);
    frame!(0);
    pointer('pointermove', 40, 150);
    frame!(16);
    pointer('pointerup', 65, 240);
  });
  expect(send).toHaveBeenCalledTimes(1);
  await act(async () => finish());
  expect(send.mock.calls.map(([action]) => action)).toMatchObject([
    { kind: 'drag', drop: false, point: { x: 20, y: 120 } },
    { kind: 'drag', drop: true, point: { x: 65, y: 240 } },
  ]);
});

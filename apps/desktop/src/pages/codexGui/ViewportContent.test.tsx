// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ViewportContent } from '../../../../../shared/chat/ViewportContent';

const observers = new Set<Observer>();
class Observer {
  targets = new Set<Element>();
  constructor(private callback: IntersectionObserverCallback) { observers.add(this); }
  observe = (target: Element) => this.targets.add(target);
  unobserve = (target: Element) => this.targets.delete(target);
  disconnect = () => { this.targets.clear(); observers.delete(this); };
  notify(target: Element, visible: boolean) {
    this.notifyBatch([target], visible);
  }
  notifyBatch(targets: Element[], visible: boolean) {
    const entries = targets.map(target => ({ target, isIntersecting: visible }) as IntersectionObserverEntry);
    this.callback(entries, this as unknown as IntersectionObserver);
  }
}
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('IntersectionObserver', Observer);
  container = document.createElement('div'); document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  expect(observers.size).toBe(0);
  container.remove(); vi.unstubAllGlobals();
});
async function visible(target: Element, next: boolean) {
  await act(async () => {
    for (const observer of observers) if (observer.targets.has(target)) observer.notify(target, next);
  });
}

it('constructs only nearby content, preserves measured height, and shares its viewport observer', async () => {
  const render = vi.fn(() => <p>Expensive rich content</p>);
  await act(async () => root.render(<><ViewportContent image>{render}</ViewportContent>
    <ViewportContent image>{render}</ViewportContent></>));
  const slots = container.querySelectorAll<HTMLElement>('[data-viewport-content]');
  expect(render).not.toHaveBeenCalled();
  expect(observers.size).toBe(1);
  slots[0].getBoundingClientRect = () => ({ height: 320, width: 600 }) as DOMRect;
  await visible(slots[0], true);
  expect(render).toHaveBeenCalledTimes(1);
  await visible(slots[0], false);
  expect(container.querySelector('p')).toBeNull();
  expect(slots[0].style.height).toBe('320px');
  await visible(slots[0], true);
  expect(container.querySelectorAll('p')).toHaveLength(1);
});

it('checks for dialogs once when a whole page moves out of view', async () => {
  await act(async () => root.render(<>{Array.from({ length: 20 }, (_, i) =>
    <ViewportContent key={i}>{() => <p>{i}</p>}</ViewportContent>)}</>));
  const observer = [...observers][0];
  const query = vi.spyOn(document, 'querySelector');
  try {
    await act(async () => observer.notifyBatch([...observer.targets], false));
    expect(query.mock.calls.filter(([selector]) => selector.includes('dialog'))).toHaveLength(1);
    expect(container.querySelectorAll('p')).toHaveLength(0);
  } finally { query.mockRestore(); }
});

it.each([false, true])('recycles messages beside the workspace drawer (hidden: %s)', async hidden => {
  await act(async () => root.render(<>
    <aside role="dialog" data-details-panel hidden={hidden} />
    <ViewportContent>{() => <p>Long conversation</p>}</ViewportContent>
  </>));
  const slot = container.lastElementChild!;
  await visible(slot, false);
  expect(slot.getAttribute('data-viewport-content')).toBe('placeholder');
  expect(container.querySelector('p')).toBeNull();
  await visible(slot, true);
  expect(slot.textContent).toBe('Long conversation');
});

it.each([
  <aside role="dialog" data-details-panel><div role="dialog" /></aside>,
  <><aside role="dialog" data-details-panel hidden /><dialog open /></>,
  <aside role="dialog" data-details-panel aria-modal="true" />,
  <div role="dialog" />,
])('keeps message content while a real dialog is open (%#)', async dialog => {
  await act(async () => root.render(<>{dialog}<ViewportContent>{() => <p>Preview</p>}</ViewportContent></>));
  const slot = container.lastElementChild!;
  await visible(slot, false);
  expect(slot.textContent).toBe('Preview');
});

it('preserves focus and selected text when scrolling beside a workspace drawer', async () => {
  await act(async () => root.render(<>
    <aside role="dialog" data-details-panel />
    <ViewportContent>{() => <button>Copy</button>}</ViewportContent>
  </>));
  const slot = container.lastElementChild!;
  const button = container.querySelector('button')!;
  button.focus();
  await visible(slot, false);
  expect(document.activeElement).toBe(button);
  button.blur();
  window.getSelection()!.selectAllChildren(button);
  await visible(slot, false);
  expect(window.getSelection()!.toString()).toBe('Copy');
  window.getSelection()!.removeAllRanges();
  await visible(slot, false);
  expect(slot.firstChild).toBeNull();
});

it('keeps the middle of a multi-message selection when it leaves the viewport', async () => {
  await act(async () => root.render(<>
    <aside role="dialog" data-details-panel />
    {['first', 'middle', 'last', 'outside'].map(text =>
      <ViewportContent key={text}>{() => <p>{text}</p>}</ViewportContent>)}
  </>));
  const [first, middle, last, outside] = Array.from(container.querySelectorAll('p'));
  const selection = window.getSelection()!;
  selection.setBaseAndExtent(first, 0, last, 1);
  const slot = middle.parentElement!;
  await visible(slot, false);
  await visible(outside.parentElement!, false);
  expect(outside.isConnected).toBe(false);
  expect(selection.toString()).toBe('firstmiddlelast');
  selection.removeAllRanges();
  await visible(slot, false);
  expect(slot.firstChild).toBeNull();
});

it('retains an active editor while its message is offscreen', async () => {
  await act(async () => root.render(<ViewportContent>{() => <textarea defaultValue="Draft" />}</ViewportContent>));
  const slot = container.firstElementChild!;
  await visible(slot, true);
  const editor = container.querySelector('textarea')!;
  editor.value = 'Unsaved draft';
  await visible(slot, false);
  expect(container.querySelector('textarea')).toBe(editor);
  expect(editor.value).toBe('Unsaved draft');
});

it('does not construct nested image loaders until their own slot enters the viewport', async () => {
  const image = vi.fn(() => <img alt="Screenshot" src="data:image/png;base64,aQ==" />);
  await act(async () => root.render(<ViewportContent>{() =>
    <ViewportContent image>{image}</ViewportContent>}</ViewportContent>));
  const row = container.firstElementChild!;
  await visible(row, true);
  const slot = row.firstElementChild!;
  expect(image).not.toHaveBeenCalled();
  await visible(slot, true);
  expect(image).toHaveBeenCalledTimes(1);
  await visible(row, false);
  expect(container.querySelector('img')).toBeNull();
  expect([...observers][0].targets.size).toBe(1);
});

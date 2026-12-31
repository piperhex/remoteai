// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useEditorReload } from '../../../../../shared/notes/useEditorReload';

const request = vi.fn<(id: number) => void>();
const position = { mode: 'ir', ratio: .4, visible: true, preview: undefined,
  selection: { start: 5, end: 7, backwards: false } } as const;
let root: ReturnType<typeof createRoot>;
let editor: ReturnType<typeof useEditorReload>;

function Editor({ layout, active }: { layout: string; active: boolean }) {
  editor = useEditorReload(layout, active, request);
  return null;
}

const show = (layout: string, active = true) => act(() => root.render(<Editor layout={layout} active={active} />));
const reply = (request: number) => act(() => editor.receive({ type: 'bookmark', request, position }));

beforeEach(() => {
  request.mockClear();
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.createElement('div'));
  show('zh');
  act(() => editor.markReady());
});
afterEach(() => {
  act(() => root.unmount());
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('only asks an active editor for a bookmark once and ignores superseded replies', () => {
  show('en', false);
  expect(request).not.toHaveBeenCalled();
  show('en');
  show('en');
  expect(request).toHaveBeenCalledOnce();
  show('ja');
  expect(request).toHaveBeenCalledTimes(2);
  reply(1);
  expect(editor.frame).toEqual({ layout: 'zh' });
  reply(2);
  expect(editor.ready).toBe(false);
  expect(editor.frame).toEqual({ layout: 'ja', position });
  show('ru');
  expect(editor.frame).toEqual({ layout: 'ru', position });
  expect(request).toHaveBeenCalledTimes(2);
  act(() => editor.markReady());
  expect(editor.ready).toBe(true);
});

it('waits for composition and cancels its request if the original language is restored', () => {
  show('en');
  act(() => editor.receive({ type: 'bookmark', request: 1, composing: true }));
  act(() => vi.advanceTimersByTime(10_000));
  expect(editor.frame.layout).toBe('zh');
  show('zh');
  reply(1);
  expect(editor.frame).toEqual({ layout: 'zh' });
  expect(editor.ready).toBe(true);
});

it('recovers from an unresponsive frame without accepting its late bookmark', () => {
  show('en');
  act(() => vi.advanceTimersByTime(10_000));
  expect(editor.frame).toEqual({ layout: 'en' });
  act(() => editor.markReady());
  reply(1);
  expect(editor.frame.position).toBeUndefined();
  show('ja');
  expect(vi.getTimerCount()).toBe(1);
});

// @vitest-environment jsdom
import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useFrameStartup } from '../../../../shared/file-preview/useFrameStartup';

let root: Root;
let frame: ReturnType<typeof useFrameStartup>;

function Fixture() {
  frame = useFrameStartup();
  return null;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.createElement('div'));
  act(() => root.render(<StrictMode><Fixture /></StrictMode>));
});

afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('preserves a mind map ready message received before iframe load', () => {
  act(() => { frame.ready(); frame.waitForReply(); });
  act(() => { vi.advanceTimersByTime(60_000); });
  expect(frame.phase).toBe('ready');
});

it('reports an unresponsive frame, ignores a late reply and lets a new attempt start', () => {
  act(() => { vi.advanceTimersByTime(15_000); });
  expect(frame.phase).toBe('failed');
  act(() => { frame.ready(); frame.waitForReply(); });
  expect(frame.phase).toBe('failed');
  act(() => frame.retry());
  expect(frame.phase).toBe('loading');
  act(() => frame.waitForReply());
  act(() => { vi.advanceTimersByTime(2_000); });
  expect(frame.phase).toBe('failed');
});

it('allows time for Office rendering once the private port acknowledges opening', () => {
  act(() => frame.waitForReply());
  act(() => frame.ready());
  act(() => { vi.advanceTimersByTime(60_000); });
  expect(frame.phase).toBe('ready');
  expect(vi.getTimerCount()).toBe(0);
});

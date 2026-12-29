// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { useLoungeTimeFormatter } from '../../../../shared/lounge/messageTime';

function Marker({ active }: { active: boolean }) {
  const format = useLoungeTimeFormatter('zh-CN', active);
  return <time>{format('2026-01-02T17:22:00')}</time>;
}

it.each(['focus', 'visibilitychange'])('refreshes on %s and re-entry with one active midnight timer', event => {
  const target = event === 'focus' ? window : document;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    vi.setSystemTime(new Date(2026, 0, 2, 23, 59, 59));
    act(() => root.render(<Marker active />));
    expect(container.textContent).toBe('05:22 PM');
    act(() => { vi.advanceTimersByTime(1000); });
    expect(container.textContent).toBe('昨天 05:22 PM');
    vi.setSystemTime(new Date(2026, 0, 4, 9));
    act(() => { target.dispatchEvent(new Event(event)); });
    expect(container.textContent).toBe('星期五 05:22 PM');
    expect(vi.getTimerCount()).toBe(1);
    act(() => root.render(<Marker active={false} />));
    act(() => { target.dispatchEvent(new Event(event)); });
    expect(vi.getTimerCount()).toBe(0);
    vi.setSystemTime(new Date(2026, 0, 5, 9));
    act(() => root.render(<Marker active />));
    expect(container.textContent).toBe('2026/01/02 05:22 PM');
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

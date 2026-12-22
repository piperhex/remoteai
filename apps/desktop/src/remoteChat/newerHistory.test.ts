import { expect, it, vi } from 'vitest';
import { readNewerHistory } from '../../../../shared/remote-chat/client/newerHistory';
import { HistoryReader } from '../../../../shared/remote-chat/client/historyReader';
import { historyDelta, type HistoryVersion } from '../../../../shared/remote-chat/historySync';
import { residentHistory, residentPage } from '../../../../shared/remote-chat/client/residentHistory';
import { parseHistoryWindow, sliceHistory, type HistoryWindow } from '../../../../shared/remote-chat/historyPage';
import type { Thread } from '../../../../shared/conversation/types';

function thread(first: number, count: number): Thread {
  return { id: 'numbered', cwd: '', preview: '', updatedAt: 1,
    turns: [{ id: 'turn', status: 'inProgress', items: Array.from({ length: count }, (_, i) => ({
      id: String(first + i), type: 'agentMessage', phase: 'commentary', text: String(first + i),
    })) }] };
}

const live = { thread: thread(990, 10), page: { hasMore: true } };
const cursor = (n: number) => ({ turnId: 'turn', itemId: String(n) });

it('checks forward cursors without changing existing read requests', () => {
  expect(parseHistoryWindow({})).toEqual({});
  expect(parseHistoryWindow({ older: true })).toEqual({ older: true });
  const next = { start: cursor(9), newer: true, bounded: true };
  expect(parseHistoryWindow(next)).toEqual(next);
  expect(() => parseHistoryWindow({ newer: true })).toThrow();
  expect(() => parseHistoryWindow({ ...next, newer: 'yes' })).toThrow();
  expect(() => parseHistoryWindow({ ...next, older: true })).toThrow();
});

it('reads the adjacent page on an older PC that ignores the forward flag and trims the front', async () => {
  const source = thread(0, 1000);
  const read = vi.fn(async (window: HistoryWindow) => {
    const sliced = sliceHistory(source, { ...window, newer: undefined, deferProcesses: window.deferProcesses ?? true });
    const { thread: result, cut } = residentHistory(sliced.thread, window.older);
    return { thread: result, page: { ...residentPage(result, true),
      hasNewer: cut && window.older, trimmedOlder: cut && !window.older } };
  });
  const result = await readNewerHistory(thread(0, 400), live, read);
  expect(read).toHaveBeenCalledTimes(2);
  expect(read).toHaveBeenLastCalledWith({ start: cursor(399), older: true, bounded: true, deferProcesses: false });
  const items = result!.thread.turns![0].items;
  expect(items[0].id).toBe('389');
  expect(items.at(-1)?.id).toBe('788');
  expect(result!.page.hasNewer).toBe(true);
});

it('continues from the last item if large replies consume the entire overlap budget', async () => {
  const read = vi.fn(async (window: HistoryWindow) => {
    const first = Number(window.start!.itemId);
    return { thread: thread(first, 2), page: { hasMore: true, hasNewer: true } };
  });
  const result = await readNewerHistory(thread(0, 10), live, read);
  expect(read.mock.calls.map(([window]) => window.start)).toEqual([cursor(5), cursor(9)]);
  expect(result!.thread.turns![0].items.map(item => item.id)).toEqual(['9', '10']);
});

it('retries by item when a legacy PC omits the current cursor inside a long group', async () => {
  const source = thread(0, 1000);
  const request = vi.fn(async ({ window, known }: { window: HistoryWindow; known: HistoryVersion }) => {
    const sliced = sliceHistory(source, window);
    const { thread: page, cut } = residentHistory(sliced.thread, true);
    return { ...historyDelta(page, known), page: { ...sliced.page, hasNewer: cut } };
  });
  const reader = new HistoryReader(request);
  const window = { older: true, start: cursor(600), bounded: true, deferProcesses: true };
  const result = await reader.read(thread(600, 400), window);
  expect(request.mock.calls.map(([body]) => body.window)).toEqual([window, { ...window, deferProcesses: false }]);
  const items = result.thread.turns![0].items;
  expect(items[0].id).toBe('590');
  expect(items.map(item => item.id)).toContain('600');
});

it('rejoins a cached overlapping live page without a network round trip', async () => {
  const read = vi.fn();
  expect(await readNewerHistory(thread(988, 8), live, read)).toBe(live);
  expect(read).not.toHaveBeenCalled();
});

it.each(['2', 'turn:message:2', 'turn:work:2', 'turn:activities:2'])(
  'keeps the visible row %s even when folded tools fill the second half of the page', async id => {
    const read = vi.fn(async (window: HistoryWindow) => ({
      thread: thread(Number(window.start!.itemId), 10), page: { hasMore: true, hasNewer: true },
    }));
    await readNewerHistory(thread(0, 10), live, read, id);
    expect(read).toHaveBeenCalledExactlyOnceWith({ start: cursor(2), newer: true, bounded: true });
  },
);

import { expect, it } from 'vitest';
import { HISTORY_CONTENT_CHARS, HISTORY_ENTRY_LIMIT, TOOL_PREVIEW_CHARS, historyChars } from '../../../../shared/chat/historyBudget';
import { residentHistory, residentPage, residentWindow } from '../../../../shared/remote-chat/client/residentHistory';
import { newerPage, readingWindow, type ReadingWindow } from '../../../../shared/remote-chat/client/readingWindow';
import { timelineRequestErrors } from '../../../../shared/conversation/turnRequestErrors';
import { applyChatEvent, updateThread } from '../../../../shared/remote-chat/client/events';
import { initialChatState } from '../../../../shared/remote-chat/client/types';
import type { GuiEvent, Thread } from '../../../../shared/conversation/types';

const thread: Thread = { id: 'chat', cwd: '', preview: '', updatedAt: 0, turns: [
  { id: 'turn', status: 'inProgress', items: [] },
] };

it('replaces cumulative command output with an exact detail reference while preserving original host data', () => {
  const delta: GuiEvent = { method: 'item/commandExecution/outputDelta', params: {
    threadId: thread.id, turnId: 'turn', itemId: 'cmd', delta: 'x'.repeat(16 * 1024),
  } };
  let state = { ...initialChatState(), selected: thread };
  for (let index = 0; index < 1024; index++) state = { ...state, selected: applyChatEvent(state, delta).selected! };
  expect(state.selected.turns![0].items[0]).toMatchObject({ detailsRef: { threadId: 'chat', turnId: 'turn', itemId: 'cmd' } });
  expect(historyChars(state.selected)).toBeLessThan(TOOL_PREVIEW_CHARS);
  const host = updateThread(updateThread(thread, delta), delta);
  expect(host.turns![0].items[0].aggregatedOutput).toHaveLength(2 * delta.params.delta!.length);
});

it('bounds both ends of an oversized turn and keeps the exact body address of a single oversized reply', () => {
  const text = 'A'.repeat(16 * 1024 * 1024);
  const turns = [{ ...thread.turns![0], diff: text, items: Array.from({ length: 1010 }, (_, i) =>
    ({ id: String(i), type: 'agentMessage', text: i === 1009 ? text : String(i) })) }];
  const history = { ...thread, turns };
  const recent = residentHistory(history);
  expect(recent.thread.turns![0].items).toHaveLength(HISTORY_ENTRY_LIMIT);
  expect(residentPage(recent.thread, true).start?.itemId).toBe(String(1010 - HISTORY_ENTRY_LIMIT));
  const item = recent.thread.turns![0].items.at(-1)!;
  expect(item).toMatchObject({ deferredBody: true, detailsRef: { threadId: 'chat', turnId: 'turn', itemId: '1009' } });
  expect(item.text!.length).toBeLessThan(text.length);
  expect(historyChars(recent.thread)).toBeLessThan(HISTORY_CONTENT_CHARS);
  const previous = residentHistory(history, true);
  expect(previous.thread.turns![0].items[0].id).toBe('0');
  expect(previous.cut).toBe(true);
});

it('keeps the message cursor across a long run of empty lifecycle turns', () => {
  const empty = Array.from({ length: HISTORY_ENTRY_LIMIT + 10 }, (_, i) => ({ id: String(i), status: 'completed', items: [] }));
  const history = residentHistory({ ...thread, turns: [
    { ...thread.turns![0], items: [{ id: 'message', type: 'agentMessage' }] }, ...empty,
  ] });
  expect(residentPage(history.thread, true).start?.itemId).toBe('message');
  expect(history.thread.turns?.at(-1)?.id).toBe(empty.at(-1)?.id);
});

it('reserves overlap for the current cursor even when the byte limit is reached before the item limit', () => {
  const text = 'x'.repeat(Math.floor(HISTORY_CONTENT_CHARS / 7));
  const items = Array.from({ length: 20 }, (_, i) => ({ id: String(i), type: 'agentMessage', text }));
  const source = { ...thread, turns: [{ id: 'turn', status: 'failed', items }] };
  const start = { turnId: 'turn', itemId: '14' };
  const result = residentWindow(source, { older: true, start });
  expect(result.trimmedStart).toBe(true);
  expect(result.cut).toBe(true);
  expect(historyChars(result.thread)).toBeLessThan(HISTORY_CONTENT_CHARS);
  const [page] = result.thread.turns!;
  expect(page.items).toContain(items[13]);
  expect(page.items).toContain(items[14]);
  expect(page).toMatchObject({ historyStartsMidTurn: true, historyEndsMidTurn: true });
  const errors = ['1', '13', '18'].map(id => ({ id, itemCount: Number(id) + 1, afterItemId: id, willRetry: false }));
  expect(timelineRequestErrors({ ...page, requestErrors: errors })).toEqual([errors[1]]);
  expect(timelineRequestErrors(page)).toEqual([]);
  expect(timelineRequestErrors(source.turns[0])).toHaveLength(1);
});

it.each([false, true])('includes list indices and the partial turn marker in the content limit (older=%s)', older => {
  const items = Array.from({ length: HISTORY_ENTRY_LIMIT }, (_, i) =>
    ({ id: String(i).padStart(3, '0'), type: 'agentMessage', text: '' }));
  const wrap = (rows: typeof items) => ({ ...thread, turns: [{ ...thread.turns![0], items: rows }] });
  const remaining = HISTORY_CONTENT_CHARS - historyChars(wrap(items));
  const filled = items.map((item, i) => ({ ...item, text: 'a'.repeat(
    Math.floor(remaining / items.length) + (i === 1 ? remaining % items.length : 0)) }));
  const full = wrap(filled);
  expect(historyChars(full)).toBe(HISTORY_CONTENT_CHARS);
  expect(residentHistory(full, older).cut).toBe(false);

  const extra = { ...filled[0], id: 'end' };
  const page = residentHistory(wrap([...filled, extra]), older);
  expect(page.cut).toBe(true);
  expect(historyChars(page.thread)).toBeLessThanOrEqual(HISTORY_CONTENT_CHARS);
  expect(page.thread.turns![0].items).toHaveLength(HISTORY_ENTRY_LIMIT - 1);
});

it('can advance past consecutive replies just below half the limit including their enclosing turn', () => {
  const text = 'b'.repeat(HISTORY_CONTENT_CHARS / 2 - 56);
  const items = Array.from({ length: 8 }, (_, i) => ({ id: String(i), type: 'agentMessage', text }));
  const source = { ...thread, turns: [{ ...thread.turns![0], items }] };
  const start = { turnId: 'turn', itemId: '4' };
  const previous = residentWindow(source, { older: true, start });
  const next = residentWindow({ ...thread, turns: [{ ...thread.turns![0], historyStartsMidTurn: true,
    items: items.slice(4) }] }, { newer: true, start });
  for (const [page, neighbor] of [[previous, '3'], [next, '5']] as const) {
    const rows = page.thread.turns![0].items;
    expect(rows.map(row => row.id)).toEqual(expect.arrayContaining(['4', neighbor]));
    expect(rows.find(row => row.id === '4')?.detailsRef).toEqual({ threadId: thread.id, ...start });
    expect(historyChars(page.thread)).toBeLessThanOrEqual(HISTORY_CONTENT_CHARS);
  }
});

function fragment(from: number, type = 'commandExecution'): ReadingWindow {
  const items = Array.from({ length: HISTORY_ENTRY_LIMIT }, (_, index) => ({ id: String(from + index), type }));
  const turn = { id: 'turn', status: 'failed', historyStartsMidTurn: from > 0, historyEndsMidTurn: true, items };
  const part = { ...thread, turns: [turn] };
  return { thread: part, page: residentPage(part, from > 0) };
}

it('scrolls across folded pages without accumulating earlier windows or extending sync manifests', () => {
  const half = HISTORY_ENTRY_LIMIT / 2;
  let current = fragment(half * 5);
  const verify = (start: number, end: number) => {
    const visible = current.display!.turns![0].items;
    expect(visible.map(item => item.id)).toEqual(Array.from({ length: end - start }, (_, i) => String(i + start)));
    expect(current.page.start?.itemId).toBe(String(start));
    expect(current.page.hasMore).toBe(start > 0);
    expect(current.thread.turns![0].items).toHaveLength(HISTORY_ENTRY_LIMIT);
    expect(newerPage(current).turns![0].items).toEqual(visible.slice(-HISTORY_ENTRY_LIMIT));
    expect(historyChars(current.display)).toBeLessThanOrEqual(HISTORY_CONTENT_CHARS);
  };
  for (let i = 4; i >= 0; i--) {
    current = readingWindow(fragment(half * i), current, 'older');
    verify(half * i, half * Math.min(i + 4, 7));
  }
  for (let i = 3; i <= 5; i++) {
    current = readingWindow(current, fragment(half * i), 'newer');
    verify(half * (i - 2), half * (i + 2));
  }
});

it('refuses to join unrelated, reordered or ordinary message pages', () => {
  const left = fragment(0);
  const right = fragment(100);
  right.thread.turns![0].items[1].id = 'replaced';
  expect(readingWindow(left, right, 'older')).toBe(left);
  expect(readingWindow(left, right, 'newer')).toBe(right);
  expect(readingWindow(left, fragment(HISTORY_ENTRY_LIMIT + 1), 'older')).toBe(left);
  const messages = fragment(0, 'agentMessage');
  expect(readingWindow(messages, fragment(100, 'agentMessage'), 'older')).toBe(messages);
});

function acrossTurns(first: number, last: number): ReadingWindow {
  const turns = Array.from({ length: 5 }, (_, id) => {
    const from = Math.max(id * 4, first);
    const to = Math.min((id + 1) * 4, last);
    // Item IDs are local to the turn and intentionally repeat in other turns.
    const items = Array.from({ length: Math.max(0, to - from) }, (_, i) =>
      ({ id: String((from + i) % 4), type: 'commandExecution' }));
    return { id: String(id), status: 'failed', historyStartsMidTurn: from > id * 4,
      historyEndsMidTurn: to < (id + 1) * 4, items };
  }).filter(turn => turn.items.length);
  const part = { ...thread, turns };
  return { thread: part, page: residentPage(part, first > 0) };
}

it.each([4, 6])('retains the entire overlap across turns from item %i in both directions', start => {
  const left = acrossTurns(0, 14);
  const right = acrossTurns(start, 20);
  for (const direction of ['older', 'newer'] as const) {
    const view = readingWindow(left, right, direction);
    expect(view.display).toEqual(acrossTurns(0, 20).thread);
    expect(view.thread).toBe(left.thread);
    expect(view.page).toBe(left.page);
  }
});

it('does not join pages when an intermediate turn or one of its items has changed', () => {
  const left = acrossTurns(0, 14);
  const missing = acrossTurns(6, 20);
  missing.thread.turns!.splice(1, 1);
  const shorter = acrossTurns(6, 20);
  shorter.thread.turns![1].items.pop();
  const longer = acrossTurns(6, 20);
  longer.thread.turns![1].items.push({ id: 'stale', type: 'commandExecution' });
  for (const right of [missing, shorter, longer]) {
    expect(readingWindow(left, right, 'older')).toBe(left);
    expect(readingWindow(left, right, 'newer')).toBe(right);
  }
});

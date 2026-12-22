// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { ChatOperations } from './operations';
import { guiApi } from '../../../../shared/conversation/api';
import { summarizeProcesses } from '../../../../shared/conversation/processDetails';
import { summarizeCommands } from '../../../../shared/remote-chat/commandMetrics';
import { applyHistoryDelta, historyVersion } from '../../../../shared/remote-chat/historySync';
import { sliceHistory, type HistoryWindow, type PagedHistoryDelta } from '../../../../shared/remote-chat/historyPage';
import { denseHistory } from '../../../../shared/remote-chat/testing/denseHistory';
import { HISTORY_ENTRY_LIMIT } from '../../../../shared/chat/historyBudget';
import { conversationEntries } from '../../../../shared/chat/turnPresentation';
import { processMergeSource } from '../../e2e/process-merge-fixture';

vi.mock('../api/backend', () => ({ isHostedWebApp: false, invoke: vi.fn(), hasLocalBackend: false, isDesktopApp: false }));
vi.mock('../../../../shared/platform/localBackend', async () => await import('../api/backend'));
vi.mock('../../../../shared/conversation/api', () => ({ guiApi: { request: vi.fn() } }));

it.each(['direct', 'relay'] as const)('syncs folded %s history and serves legacy raw readers', async mode => {
  const raw = processMergeSource('reasoning');
  const snapshot = summarizeProcesses(raw);
  vi.mocked(guiApi.request).mockImplementation(async request => ({ thread:
    'includeToolDetails' in request && request.includeToolDetails ? raw : snapshot }) as never);
  const host = new ChatOperations();
  let sequence = 0;
  try {
    host.prepareEvent({ method: 'turn/completed', params: { threadId: raw.id, turn: raw.turns![0] } });
    for (const deferred of [true, true, false]) {
      const response = await host.execute({ kind: 'request', id: `merge:${mode}:${++sequence}`,
        method: 'request', body: { operation: 'syncHistory', threadId: raw.id, deferToolDetails: deferred,
          window: { deferProcesses: deferred } } }, mode);
      expect(response.error).toBeUndefined();
      const thread = applyHistoryDelta({ ...raw, turns: [] }, response.data as PagedHistoryDelta);
      expect(summarizeCommands(thread.turns!)).toEqual({ successfulCommandCount: 2, completedCommandCount: 2 });
      expect(thread.turns![0].items.map(item => item.type)).toEqual((deferred ? snapshot : raw)
        .turns![0].items.map(item => item.type));
    }
  } finally { host.release(); }
});

function boundedHost(mode: 'direct' | 'relay') {
  // Like the disk reader, round the cursor down to the start of its process group.
  vi.mocked(guiApi.request).mockImplementation(async request => {
    const { window } = request as { window: HistoryWindow };
    return sliceHistory(denseHistory, { ...window, newer: false }) as never;
  });
  const host = new ChatOperations();
  const full = denseHistory.turns!.flatMap(turn => turn.items.map(item => item.id));
  let thread: typeof denseHistory = { ...denseHistory, turns: [] };
  let serial = 0;
  const read = async (window: HistoryWindow) => {
    const response = await host.execute({ kind: 'request', id: `history:${++serial}`, method: 'request',
      body: { operation: 'syncHistory', threadId: thread.id, known: historyVersion(thread),
        window: { ...window, bounded: true, deferProcesses: true } } }, mode);
    expect(response.error).toBeUndefined();
    const delta = response.data as PagedHistoryDelta;
    thread = applyHistoryDelta(thread, delta);
    const ids = thread.turns!.flatMap(turn => turn.items.map(item => item.id));
    const from = full.indexOf(ids[0]);
    expect(ids.length).toBeLessThanOrEqual(HISTORY_ENTRY_LIMIT);
    expect(ids).toEqual(full.slice(from, from + ids.length));
    expect(delta.page.hasMore).toBe(from > 0);
    const entries = conversationEntries(thread.turns!);
    for (const kind of ['error', 'summary']) {
      expect(entries.some(entry => entry.kind === kind)).toBe(ids.includes('reply-12'));
    }
    return { ids, page: delta.page };
  };
  return { host, read, full };
}

it.each(['direct', 'relay'] as const)('keeps adjacent partial turns connected over %s', async mode => {
  const { host, read, full } = boundedHost(mode);
  const seen = new Set<string>();
  let start: HistoryWindow['start'];
  try {
    for (let i = 0; i < 12; i++) {
      const { ids, page } = await read({ start, older: Boolean(start) });
      if (start) {
        expect(ids).toContain(start.itemId);
        expect(ids[0]).not.toBe(start.itemId);
      }
      for (const id of ids) seen.add(id);
      if (!page.hasMore) break;
      start = page.start;
    }
    expect(seen).toEqual(new Set(full));
  } finally { host.release(); }
});

it.each(['direct', 'relay'] as const)('resumes at the exact item inside a folded group over %s', async mode => {
  const { host, read, full } = boundedHost(mode);
  const seen = new Set<string>();
  let itemId = full[0];
  try {
    for (let i = 0; i < 12; i++) {
      const { ids, page } = await read({ start: { turnId: 'recording', itemId }, newer: true });
      expect(ids[0]).toBe(itemId);
      for (const id of ids) seen.add(id);
      if (!page.hasNewer) break;
      itemId = ids[Math.floor(ids.length / 2)];
    }
    expect([...seen]).toEqual(full);
  } finally { host.release(); }
});

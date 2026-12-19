import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ChatOperations } from './operations';
import { guiApi } from '../../../../shared/conversation/api';
import type { GuiEvent, Thread } from '../../../../shared/conversation/types';
import { ChatController } from '../../../../shared/remote-chat/client/controller';
import type { ChatConnection, ConnectionEvents } from '../../../../shared/remote-chat/client/connection';
import { applyHistoryDelta, historyVersion } from '../../../../shared/remote-chat/historySync';
import { sliceHistory, type PagedHistoryDelta } from '../../../../shared/remote-chat/historyPage';
import { EventStream } from './eventStream';
import { UNSUPPORTED_OPERATION } from '../../../../shared/remote-chat/connectionErrors';

vi.mock('../../../../shared/conversation/api', () => ({ guiApi: { connect: vi.fn(), request: vi.fn(), respond: vi.fn() } }));
vi.mock('../api/backend', () => ({
  invoke: vi.fn(), hasLocalBackend: false, isDesktopApp: false, isHostedWebApp: false,
}));
vi.mock('../../../../shared/platform/localBackend', async () => await import('../api/backend'));
beforeEach(() => vi.resetAllMocks());
afterEach(() => vi.useRealTimers());

function conversation(count = 35): Thread {
  return { id: 'chat', preview: '', cwd: '', updatedAt: 1, turns: [0, 1, 2].map((group) => ({
    id: `turn-${group}`, status: 'completed', items: Array.from({ length: count }, (_, index) => ({
      id: `item-${index}`, type: 'agentMessage', text: `Message ${index}`,
    })).filter((_, index) => Math.floor(index / 12) === group),
  })) };
}

it('transfers the newest ten items from oversized history and exactly ten older bodies per page', async () => {
  const remote = conversation();
  for (const item of remote.turns![0].items) item.text = 'old'.repeat(250_000);
  expect(JSON.stringify(remote).length).toBeGreaterThan(8 * 1024 * 1024);
  vi.mocked(guiApi.request).mockImplementation(async request => {
    expect(request).toMatchObject({ operation: 'read', threadId: remote.id, window: { pageSize: 10 } });
    if (request.operation !== 'read') throw new Error('Unexpected request');
    return sliceHistory(remote, request.window);
  });
  const operations = new ChatOperations();
  let selected: Thread = { ...remote, turns: [] };
  let page: PagedHistoryDelta['page'] | undefined;
  for (const [index, expected] of [10, 20, 30, 35].entries()) {
    const response = await operations.execute({ kind: 'request', id: `page-${index}`, method: 'request',
      body: { operation: 'syncHistory', threadId: remote.id, known: historyVersion(selected),
        window: { start: page?.start, older: index > 0 } } });
    expect(response.error).toBeUndefined();
    const delta = response.data as PagedHistoryDelta;
    expect(delta.turns.flatMap((turn) => turn.items)).toHaveLength(index === 3 ? 5 : 10);
    if (index === 0) expect(JSON.stringify(delta).length).toBeLessThan(5000);
    selected = applyHistoryDelta(selected, delta);
    expect(selected.turns!.flatMap((turn) => turn.items)).toHaveLength(expected);
    page = delta.page;
    expect(page.hasMore).toBe(index < 3);
  }
});

it('keeps page anchors stable when new messages arrive and recovers from a deleted cursor', () => {
  const remote = conversation();
  const first = sliceHistory(remote);
  remote.turns!.at(-1)!.items.push({ id: 'new', type: 'agentMessage', text: 'new reply' });
  const second = sliceHistory(remote, { start: first.page.start, older: true });
  expect(second.thread.turns!.flatMap((turn) => turn.items)).toHaveLength(21);
  expect(second.page.start?.itemId).toBe('item-15');
  const reset = sliceHistory(remote, { start: { turnId: 'missing', itemId: 'deleted' }, older: true });
  expect(reset.thread.turns!.flatMap((turn) => turn.items)).toHaveLength(10);
});

async function connected(remote: Thread, legacyDetails = false) {
  const operations = new ChatOperations();
  vi.mocked(guiApi.connect).mockResolvedValue([]);
  vi.mocked(guiApi.request).mockImplementation(async (request) => request.operation === 'read'
    ? { thread: structuredClone(remote) } : { data: [], nextCursor: null });
  let handlers: ConnectionEvents;
  let serial = 0;
  const stream = new EventStream((event) => handlers.event(event));
  const controller = new ChatController((events) => {
    handlers = events;
    return { start() { events.mode('relay'); events.ready(); }, stop() {},
      async request(method, body) {
        if (legacyDetails && (body as { operation?: string })?.operation === 'historyItem') {
          throw new Error(UNSUPPORTED_OPERATION);
        }
        if ((body as { operation?: string })?.operation === 'models') return { data: [], nextCursor: null };
        const response = await operations.execute({ kind: 'request', id: String(++serial), method, body });
        if (response.error) throw new Error(response.error);
        stream.flush();
        return response.data;
      },
    } as ChatConnection;
  });
  controller.start();
  await vi.waitFor(() => expect(controller.snapshot().ready).toBe(true));
  return { controller, stream, emit: (event: GuiEvent) => stream.receive(operations.prepareEvent(event)) };
}

it.each([false, true])('keeps oversized replies readable on demand (legacy detail operation: %s)', async legacy => {
  const text = 'x'.repeat(2 * 1024 * 1024);
  const remote = conversation(2);
  remote.turns![0].items[0].text = text;
  const { controller, stream } = await connected(remote, legacy);
  try {
    await controller.select({ ...remote, turns: [] });
    const preview = controller.snapshot().selected!.turns![0].items[0];
    expect(preview.deferredBody).toBe(true);
    expect(preview.text!.length).toBeLessThan(text.length);
    expect((await controller.toolDetails(preview.detailsRef!)).item.text).toBe(text);
    expect(controller.snapshot().selected!.turns![0].items[0]).toBe(preview);
  } finally { controller.stop(); stream.close(); }
});

it('transfers a large original body only on an explicit direct detail read', async () => {
  const text = 'x'.repeat(16 * 1024 * 1024);
  const remote = conversation(2);
  remote.turns![0].items[0].text = text;
  vi.mocked(guiApi.request).mockResolvedValue({ thread: remote });
  const host = new ChatOperations();
  try {
    const body = { operation: 'historyItem', threadId: remote.id, turnId: 'turn-0', itemId: 'item-0' };
    const response = await host.execute({ kind: 'request', method: 'request', id: 'detail', body }, 'direct');
    expect(response.error).toBeUndefined();
    expect((response.data as { item: { text: string } }).item.text).toBe(text);
  } finally { host.release(); }
});

it('keeps the selected history object when a poll has no changes', async () => {
  const remote = conversation(2);
  const { controller, stream } = await connected(remote);
  try {
    await controller.select({ ...remote, turns: [] });
    const selected = controller.snapshot().selected;
    await controller.refreshSelected();
    expect(controller.snapshot().selected).toBe(selected);
  } finally { controller.stop(); stream.close(); }
});

it('advances the automatic cursor and reads older windows past the residency limit without losing the live tail', async () => {
  const remote = conversation(0);
  const items = (from: number, count: number) => Array.from({ length: count }, (_, index) =>
    ({ id: String(index + from), type: 'agentMessage', text: String(index + from) }));
  remote.turns![0].items = items(0, 100);
  const { controller, stream } = await connected(remote);
  try {
    await controller.select({ ...remote, turns: [] });
    remote.turns![0].items.push(...items(100, 1000));
    await controller.refreshSelected();
    expect(controller.snapshot().selected?.turns?.[0].items[0].id).toBe('1090');
    for (let pull = 0; pull < 41; pull++) await controller.loadOlder();
    const older = controller.snapshot().olderView!;
    expect(older.thread.turns![0].items).toHaveLength(400);
    expect(older.page.start?.itemId).toBe('680');
    controller.scrollPositions.remember(remote.id, { messageId: '690', top: -15, offset: 450 });
    controller.back();
    await controller.select({ ...remote, turns: [] });
    expect(controller.snapshot().olderView).toBe(older);
    remote.turns![0].items.push(...items(1100, 1));
    await controller.refreshSelected();
    expect(controller.snapshot().olderView).toBe(older);
    controller.showLatest();
    expect(controller.scrollPositions.get(remote.id)).toBeUndefined();
    expect(controller.snapshot().olderView).toBeUndefined();
    expect(controller.snapshot().selected?.turns?.flatMap(turn => turn.items).at(-1)?.id).toBe('1100');
  } finally { controller.stop(); stream.close(); }
});

it('retains an expanded page across selection only while a reader is paused there', async () => {
  const remote = conversation();
  const { controller, stream } = await connected(remote);
  const summary = { ...remote, turns: [] };
  try {
    await controller.select(summary);
    await controller.loadOlder();
    controller.scrollPositions.remember(remote.id, { messageId: 'item-18', top: -9, offset: 230 });
    controller.back();
    await controller.select(summary);
    const first = () => controller.snapshot().selected?.turns?.[0].items[0].id;
    expect(first()).toBe('item-15');
    controller.scrollPositions.forget(remote.id);
    controller.back();
    await controller.select(summary);
    expect(first()).toBe('item-25');
  } finally { controller.stop(); stream.close(); }
});

it.each([['item-18', false], ['item-32', true]] as const)(
  'recovers %s after an eviction only if the newest page still contains it', async (messageId, retained) => {
    const remote = conversation();
    const { controller, stream } = await connected(remote);
    vi.mocked(guiApi.request).mockImplementation(async request => request.operation === 'read'
      ? { thread: { ...remote, id: request.threadId } } : { data: [], nextCursor: null });
    try {
      await controller.select({ ...remote, turns: [] });
      await controller.loadOlder();
      controller.scrollPositions.remember(remote.id, { messageId, top: -10, offset: 120 });
      for (let visit = 0; visit < 9; visit++) await controller.select({ ...remote, id: String(visit), turns: [] });
      await controller.select({ ...remote, turns: [] });
      expect(Boolean(controller.scrollPositions.get(remote.id))).toBe(retained);
      expect(controller.snapshot().selected?.turns?.[0].items[0].id).toBe('item-25');
    } finally { controller.stop(); stream.close(); }
  });

it('cancels a pending older window when the reader returns to latest', async () => {
  const remote = conversation();
  const { controller, stream } = await connected(remote);
  try {
    await controller.select({ ...remote, turns: [] });
    let finish!: (response: { thread: Thread }) => void;
    vi.mocked(guiApi.request).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const loading = controller.loadOlder();
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    controller.showLatest();
    remote.turns!.push({ id: 'burst', status: 'completed', items: Array.from({ length: 500 }, (_, index) =>
      ({ id: 'new-' + index, type: 'agentMessage', text: String(index) })) });
    finish({ thread: remote });
    await loading;
    expect(controller.snapshot().olderView).toBeUndefined();
    expect(controller.snapshot().historyLoadingMore).toBe(false);
  } finally { controller.stop(); stream.close(); }
});

it('keeps an explicitly expanded window while a burst moves the live cursor beyond its start', async () => {
  const remote = conversation(35);
  const { controller, stream } = await connected(remote);
  try {
    await controller.select({ ...remote, turns: [] });
    await controller.loadOlder();
    const expanded = controller.snapshot().selected;
    remote.turns!.push({ id: 'burst', status: 'completed', items: Array.from({ length: 500 }, (_, i) =>
      ({ id: String(i), type: 'agentMessage', text: String(i) })) });
    await controller.refreshSelected();
    expect(controller.snapshot().olderView?.thread).toBe(expanded);
    controller.showLatest();
    expect(controller.snapshot().selected?.turns?.at(-1)?.items.at(-1)?.id).toBe('499');
  } finally { controller.stop(); stream.close(); }
});

it.each([false, true])('reads forward across a long running turn without skipping items (grouped: %s)', async grouped => {
  const remote = conversation(0);
  const turn = remote.turns![0];
  turn.status = 'inProgress';
  turn.items = Array.from({ length: 20 }, (_, i) =>
    ({ id: String(i), type: 'userMessage', text: String(i) }));
  const { controller, stream } = await connected(remote);
  controller.deferProcessDetails = grouped;
  try {
    await controller.select({ ...remote, turns: [] });
    await controller.loadOlder();
    turn.items.push(...Array.from({ length: 1050 }, (_, i) => ({
      id: String(20 + i), type: 'agentMessage', phase: 'commentary' as const, text: String(20 + i),
    })));
    await controller.refreshSelected();
    expect(controller.snapshot().olderView?.thread.turns?.[0].items.at(-1)?.id).toBe('19');
    const seen = new Set<string>();
    for (let page = 0; page < 10; page++) {
      const { olderView, selected } = controller.snapshot();
      const items = (olderView?.thread ?? selected)?.turns?.[0].items ?? [];
      expect(items.length).toBeLessThanOrEqual(400);
      if (seen.size) expect(seen.has(items[0].id), `Page ${page} after ${seen.size} items starts at ${items[0].id}`)
        .toBe(true);
      for (const item of items) seen.add(item.id);
      if (!olderView) break;
      await controller.loadNewer();
    }
    expect(controller.snapshot().olderView).toBeUndefined();
    expect([...seen]).toEqual(turn.items.map(item => item.id));
  } finally { controller.stop(); stream.close(); }
});

it.each(['shortcut', 'switch', 'stream'])('handles a delayed forward read during %s', async action => {
  const remote = conversation(20);
  const { controller, stream, emit } = await connected(remote);
  try {
    await controller.select({ ...remote, turns: [] });
    await controller.loadOlder();
    remote.turns!.push({ id: 'burst', status: 'completed', items: Array.from({ length: 401 }, (_, i) =>
      ({ id: 'new-' + i, type: 'agentMessage', text: String(i) })) });
    await controller.refreshSelected();
    expect(controller.snapshot().olderView).toBeDefined();
    let finish!: (value: { thread: Thread }) => void;
    vi.mocked(guiApi.request).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = controller.loadNewer();
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    await controller.loadNewer();
    if (action === 'shortcut') controller.showLatest();
    if (action === 'switch') controller.back();
    if (action === 'stream') emit({ method: 'turn/started', params: { threadId: remote.id,
      turn: { id: 'live', status: 'inProgress', items: [{ id: 'streamed', type: 'agentMessage', text: 'Live' }] } } });
    finish({ thread: remote });
    await pending;
    expect(controller.snapshot().historyLoading).toBe(false);
    if (action !== 'stream') expect(controller.snapshot().olderView).toBeUndefined();
    if (action === 'switch') expect(controller.snapshot().selected).toBeNull();
    if (action === 'shortcut') expect(controller.snapshot().selected?.turns?.at(-1)?.items.at(-1)?.id).toBe('new-400');
    if (action === 'stream') {
      await controller.loadNewer();
      expect(controller.snapshot().olderView).toBeUndefined();
      expect(controller.snapshot().selected?.turns?.at(-1)?.id).toBe('live');
    }
  } finally { controller.stop(); stream.close(); }
});

it('clears stale waiting on both host and client after an interrupted turn is replaced', async () => {
  const remote = conversation(2);
  const { controller, stream, emit } = await connected(remote);
  try {
    await controller.select({ ...remote, turns: [] });
    emit({ method: 'turn/started', params: { threadId: remote.id,
      turn: { id: 'old', status: 'inProgress', items: [] } } });
    emit({ method: 'item/started', params: { threadId: remote.id, turnId: 'old',
      item: { id: 'wait', type: 'sleep', status: 'inProgress', durationMs: 20_000 } } });
    expect(controller.snapshot().processing?.phase).toBe('wait');
    remote.status = { type: 'notLoaded' };
    remote.turns!.push({ id: 'continued', status: 'completed', items: [
      { id: 'answer', type: 'agentMessage', text: '测试成功' },
    ] });
    for (let refresh = 0; refresh < 2; refresh++) {
      await controller.refreshSelected();
      expect(controller.snapshot().selected?.turns?.some(turn => turn.status === 'inProgress')).toBe(false);
      expect(controller.snapshot().processing).toBeUndefined();
      expect(controller.snapshot().selected?.turns?.at(-1)?.items[0].text).toBe('测试成功');
    }
  } finally { controller.stop(); stream.close(); }
});

it('keeps a new live turn when it starts during an idle PC history read', async () => {
  const remote = { ...conversation(2), status: { type: 'idle' } };
  const { controller, stream, emit } = await connected(remote);
  try {
    await controller.select({ ...remote, turns: [] });
    let finish!: (value: { thread: Thread }) => void;
    vi.mocked(guiApi.request).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const refresh = controller.refreshSelected();
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    emit({ method: 'turn/started', params: { threadId: remote.id,
      turn: { id: 'new', status: 'inProgress', items: [] } } });
    emit({ method: 'item/completed', params: { threadId: remote.id, turnId: 'new',
      item: { id: 'answer', type: 'agentMessage', text: 'Still working' } } });
    finish({ thread: remote });
    await refresh;
    expect(controller.snapshot().selected?.turns?.at(-1)).toMatchObject({ id: 'new', status: 'inProgress',
      items: [{ text: 'Still working' }] });
    expect(controller.snapshot().processing?.turnId).toBe('new');
  } finally { controller.stop(); stream.close(); }
});

it('streams before completion even when disk history stays stale, without replaying text on refresh', async () => {
  const remote = conversation(2);
  const { controller, stream, emit } = await connected(remote);
  await controller.select({ ...remote, turns: [] });
  vi.useFakeTimers();
  emit({ method: 'turn/started', params: { threadId: remote.id,
    turn: { id: 'active', status: 'inProgress', items: [] } } });
  emit({ method: 'item/started', params: { threadId: remote.id, turnId: 'active',
    item: { id: 'answer', type: 'agentMessage', text: '' } } });
  for (const delta of ['hello', ' world']) emit({ method: 'item/agentMessage/delta', params: {
    threadId: remote.id, turnId: 'active', itemId: 'answer', delta,
  } });
  await vi.advanceTimersByTimeAsync(40);
  // The host's 40ms transport batch is followed by the client's bounded display frame.
  await vi.advanceTimersByTimeAsync(32);
  expect(controller.snapshot().selected?.turns?.at(-1)).toMatchObject({ status: 'inProgress',
    items: [{ text: 'hello world' }] });
  await controller.refreshSelected();
  expect(controller.snapshot().selected?.turns?.at(-1)?.items[0].text).toBe('hello world');
  emit({ method: 'turn/completed', params: { threadId: remote.id,
    turn: { id: 'active', status: 'completed', items: [{ id: 'answer', type: 'agentMessage', text: 'hello world' }] } } });
  await vi.advanceTimersByTimeAsync(100);
  expect(controller.snapshot().selected?.turns?.at(-1)).toMatchObject({ status: 'completed',
    items: [{ text: 'hello world' }] });
  controller.stop();
  stream.close();
  expect(vi.getTimerCount()).toBe(0);
});

it.each([2, 35])('loads earlier items once and ignores results after leaving (%i items)', async (count) => {
  const remote = conversation(count);
  const { controller, stream } = await connected(remote);
  await controller.select({ ...remote, turns: [] });
  let finish!: (value: { thread: Thread }) => void;
  vi.mocked(guiApi.request).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const requests = vi.mocked(guiApi.request).mock.calls.length;
  const older = controller.loadOlder();
  expect(controller.snapshot()).toMatchObject({ historyLoading: true, historyLoadingMore: true });
  await controller.loadOlder();
  await controller.refreshSelected();
  expect(vi.mocked(guiApi.request).mock.calls.length).toBe(requests + 1);
  controller.back();
  finish({ thread: remote });
  await older;
  expect(controller.snapshot()).toMatchObject({ selected: null, historyLoading: false, historyLoadingMore: false });
  controller.stop();
  stream.close();
});

it('does not move an unfinished answer below subsequent steering when disk history omits it', async () => {
  const initial = { id: 'user', type: 'userMessage', text: 'Check downloads' };
  const remote: Thread = { id: 'chat', preview: '', cwd: '', updatedAt: 1,
    turns: [{ id: 'active', status: 'inProgress', items: [initial] }] };
  const { controller, stream, emit } = await connected(remote);
  try {
    await controller.select({ ...remote, turns: [] });
    const partial = { id: 'partial', type: 'agentMessage', phase: 'final_answer' as const, text: 'Partial answer' };
    const supplement = { id: 'supplement', type: 'userMessage', text: 'Add pipelining' };
    const latest = { id: 'latest', type: 'agentMessage', phase: 'commentary' as const, text: 'Implementing it' };
    for (const item of [partial, supplement, latest]) emit({ method: 'item/started',
      params: { threadId: remote.id, turnId: 'active', item } });
    remote.turns![0].items = [initial, supplement, latest];
    for (let refresh = 0; refresh < 2; refresh++) {
      await controller.refreshSelected();
      expect(controller.snapshot().selected?.turns?.[0].items.map(item => item.id))
        .toEqual(['user', 'partial', 'supplement', 'latest']);
    }
  } finally { controller.stop(); stream.close(); }
});

it('joins a running reply during a delayed read without losing its prefix or replaying buffered tokens', async () => {
  const remote: Thread = { id: 'chat', preview: '', cwd: '', updatedAt: 1, turns: [{ id: 'active',
    status: 'inProgress', startedAt: Date.now() / 1000,
    items: [{ id: 'answer', type: 'agentMessage', text: 'hello' }] }] };
  const { controller, stream, emit } = await connected(remote);
  emit({ method: 'turn/started', params: { threadId: remote.id, turn: remote.turns![0] } });
  let finish!: (value: { thread: Thread }) => void;
  vi.mocked(guiApi.request).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const reading = controller.select({ ...remote, turns: [] });
  vi.useFakeTimers();
  emit({ method: 'item/agentMessage/delta', params: {
    threadId: remote.id, turnId: 'active', itemId: 'answer', delta: ' world',
  } });
  await vi.advanceTimersByTimeAsync(40);
  emit({ method: 'thread/tokenUsage/updated', params: { threadId: remote.id } });
  emit({ method: 'item/agentMessage/delta', params: {
    threadId: remote.id, turnId: 'active', itemId: 'answer', delta: '!',
  } });
  finish({ thread: remote });
  await reading;
  await vi.advanceTimersByTimeAsync(40);
  expect(controller.snapshot().selected?.turns?.[0].items[0].text).toBe('hello world!');
  controller.stop();
  stream.close();
  expect(vi.getTimerCount()).toBe(0);
});

it.each([2, 35])('queues one older page behind a background refresh (%i items)', async (count) => {
  const remote = conversation(count);
  const { controller, stream } = await connected(remote);
  await controller.select({ ...remote, turns: [] });
  const before = vi.mocked(guiApi.request).mock.calls.length;
  let finish!: (value: { thread: Thread }) => void;
  vi.mocked(guiApi.request).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const refresh = controller.refreshSelected();
  await controller.loadOlder();
  await controller.loadOlder();
  expect(controller.snapshot().historyLoadingMore).toBe(true);
  expect(vi.mocked(guiApi.request).mock.calls.length).toBe(before + 1);
  finish({ thread: remote });
  await refresh;
  await vi.waitFor(() => expect(controller.snapshot().historyLoading).toBe(false));
  expect(vi.mocked(guiApi.request).mock.calls.length).toBe(before + 2);
  expect(controller.snapshot().selected?.turns?.flatMap((turn) => turn.items)).toHaveLength(Math.min(count, 20));
  controller.stop();
  stream.close();
});

it.each([0, 2])('retries exhausted history and discovers missing messages (%i items)', async (count) => {
  const remote = conversation(count);
  const { controller, stream } = await connected(remote);
  await controller.select({ ...remote, turns: [] });
  expect(controller.snapshot().historyHasMore).toBe(false);
  const before = vi.mocked(guiApi.request).mock.calls.length;
  await controller.loadOlder();
  await controller.loadOlder();
  expect(vi.mocked(guiApi.request).mock.calls.length).toBe(before + 2);
  expect(controller.snapshot().historyHasMore).toBe(false);
  remote.turns![0].items.unshift({ id: 'recovered', type: 'userMessage', text: 'Earlier message' });
  await controller.loadOlder();
  expect(controller.snapshot().selected?.turns?.flatMap((turn) => turn.items).map((item) => item.id))
    .toEqual(['recovered', ...Array.from({ length: count }, (_, index) => `item-${index}`)]);
  controller.stop();
  stream.close();
});

it('allows a failed pull to be retried without clearing the visible history', async () => {
  const remote = conversation(2);
  const { controller, stream } = await connected(remote);
  await controller.select({ ...remote, turns: [] });
  const selected = controller.snapshot().selected;
  vi.mocked(guiApi.request).mockRejectedValueOnce(new Error('暂时无法加载，请重试。'));
  await controller.loadOlder();
  expect(controller.snapshot()).toMatchObject({ selected, error: '暂时无法加载，请重试。',
    historyLoading: false, historyLoadingMore: false });
  await controller.loadOlder();
  expect(controller.snapshot()).toMatchObject({ selected, error: '', historyLoadingMore: false });
  controller.stop();
  stream.close();
});
vi.mock('./queue', () => ({ remoteQueue: { request: async () => ({ revision: 0, threads: {} }) } }));

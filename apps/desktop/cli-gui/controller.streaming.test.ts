import { afterEach, expect, it, vi } from 'vitest';
import { CliController } from '../../../shared/cli-gui/controller';
import type { CliChange, CliHistory, CliRequest, CliSession } from '../../../shared/cli-gui/types';
import { createCliGuiFixture } from '../e2e/cli-gui-fixture';

afterEach(() => vi.useRealTimers());

async function setup(engine: 'claude' | 'gemini') {
  vi.useFakeTimers();
  const fixture = createCliGuiFixture();
  let changed: (change?: CliChange) => void = () => {};
  let pendingRead: Promise<CliHistory> | undefined;
  const calls: CliRequest[] = [];
  const controller = new CliController({
    subscribe: listener => { changed = listener; return () => { changed = () => {}; }; },
    request: async <T,>(input: CliRequest) => {
      calls.push(input);
      if (input.action === 'read' && pendingRead) return await pendingRead as T;
      return fixture.transport.request<T>(input);
    },
  });
  const stop = controller.start();
  await controller.refresh();
  await vi.advanceTimersByTimeAsync(0);
  const session = (await fixture.transport.request<CliSession[]>({
    engine, action: 'list', archived: false,
  }))[0];
  controller.open(session);
  await controller.refresh();
  await vi.advanceTimersByTimeAsync(0);
  calls.length = 0;
  return { controller, calls, fixture, changed: (change?: CliChange) => changed(change), stop,
    holdRead: (promise: Promise<CliHistory>) => { pendingRead = promise; } };
}

it.each(['claude', 'gemini'] as const)('coalesces %s reply events without waiting for metadata', async engine => {
  const test = await setup(engine);
  for (let index = 0; index < 10; index++) test.changed();
  await vi.advanceTimersByTimeAsync(79);
  expect(test.calls).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(1);
  expect(test.calls.map(call => call.action)).toEqual(['read']);
  test.changed();
  await vi.advanceTimersByTimeAsync(80);
  expect(test.calls.map(call => call.action)).toEqual(['read', 'read']);
  test.stop();
});

it('does not request another history page while a running session is quiet', async () => {
  const test = await setup('claude');
  test.fixture.setHistory('claude', test.controller.getSnapshot().history!.entries, 'running');
  test.changed();
  await vi.advanceTimersByTimeAsync(80);
  test.calls.length = 0;
  test.changed();
  await vi.advanceTimersByTimeAsync(80);
  expect(test.calls.map(call => call.action)).toEqual(['read']);
  await vi.advanceTimersByTimeAsync(300_000);
  expect(test.calls.map(call => call.action)).toEqual(['read']);
  test.stop();
});

it('coalesces a linked running conversation and never polls its inactive provider', async () => {
  const test = await setup('gemini');
  test.controller.patch({ links: [{ sessions: { claude: 'claude-history', gemini: 'gemini-history' },
    segments: [{ engine: 'claude', through: 1 }, { engine: 'gemini' }] }] });
  const entries = test.controller.getSnapshot().history!.entries;
  test.fixture.setHistory('gemini', entries, 'running');
  const change = { engine: 'gemini', id: 'gemini-history', history: true } as const;
  test.changed(change);
  await vi.advanceTimersByTimeAsync(80);
  expect(test.controller.getSnapshot().history?.session.status).toBe('running');
  expect(test.controller.getSnapshot().companion?.session.id).toBe('claude-history');
  test.calls.length = 0;
  await vi.advanceTimersByTimeAsync(300_000);
  expect(test.calls).toHaveLength(0);
  test.fixture.setHistory('gemini', entries, 'idle');
  test.changed(change);
  test.changed(change);
  await vi.advanceTimersByTimeAsync(80);
  expect(test.calls).toEqual([{ action: 'read', engine: 'gemini', id: change.id, previews: true }]);
  expect(test.controller.getSnapshot().history?.session.status).toBe('idle');
  test.stop();
});

it('waits for matching history notifications when a permission is pending, then stops after unmount', async () => {
  const test = await setup('gemini');
  const session = test.controller.getSnapshot().selected!;
  const history = test.controller.getSnapshot().history!;
  test.holdRead(Promise.resolve({ ...history, session: { ...session,
    permissions: [{ id: 'prompt', title: 'Allow', actions: [] }] } }));
  const change = { engine: session.engine, id: session.id, history: true };
  test.changed({ changes: [change, change] });
  await vi.advanceTimersByTimeAsync(80);
  expect(test.controller.getSnapshot().selected?.permissions).toHaveLength(1);
  test.calls.length = 0;
  test.changed({ ...change, id: 'another-thread' });
  await vi.advanceTimersByTimeAsync(300_000);
  expect(test.calls).toHaveLength(0);
  test.holdRead(Promise.resolve(history));
  test.changed(change);
  await vi.advanceTimersByTimeAsync(80);
  expect(test.controller.getSnapshot().selected?.permissions).toEqual([]);
  test.changed(change);
  test.stop();
  await vi.advanceTimersByTimeAsync(300_000);
  expect(test.calls.map(call => call.action)).toEqual(['read']);
});

it('refreshes installation progress only on runtime changes and restores one snapshot after reconnect', async () => {
  const test = await setup('claude');
  test.fixture.setInstallProgress('claude', { phase: 'downloading', downloaded: 10 });
  test.changed({ changes: [{ runtime: true }, { runtime: true }] });
  await vi.advanceTimersByTimeAsync(80);
  expect(test.controller.getSnapshot().runtime.claude).toMatchObject({ status: 'installing', progress: { downloaded: 10 } });
  expect(test.calls.filter(call => call.action === 'status')).toHaveLength(2);
  test.calls.length = 0;
  await vi.advanceTimersByTimeAsync(300_000);
  expect(test.calls).toHaveLength(0);
  test.fixture.finishInstall('claude');
  test.changed({ runtime: true });
  await vi.advanceTimersByTimeAsync(80);
  expect(test.controller.getSnapshot().runtime.claude?.status).toBe('ready');
  expect(test.calls.filter(call => call.action === 'read')).toHaveLength(1);
  test.stop();
  test.calls.length = 0;
  const disconnect = test.controller.start();
  await vi.advanceTimersByTimeAsync(300_000);
  expect(test.calls.filter(call => call.action === 'status')).toHaveLength(2);
  expect(test.calls.filter(call => call.action === 'read')).toHaveLength(1);
  disconnect();
});

it('keeps runtime invalidation that arrives before an earlier metadata refresh finishes', async () => {
  const test = await setup('claude');
  let finish!: () => void;
  const wait = new Promise<void>(resolve => { finish = resolve; });
  const original = test.fixture.transport.request;
  let first = true;
  test.fixture.transport.request = async <T,>(input: CliRequest) => {
    if (first && input.action === 'list') { first = false; await wait; }
    return original<T>(input);
  };
  test.changed({ runtime: true });
  await vi.advanceTimersByTimeAsync(80);
  test.fixture.setInstallProgress('claude', { phase: 'verifying', downloaded: 50 });
  test.changed({ runtime: true });
  await vi.advanceTimersByTimeAsync(80);
  finish();
  await vi.advanceTimersByTimeAsync(0);
  expect(test.controller.getSnapshot().runtime.claude?.progress?.phase).toBe('verifying');
  expect(test.calls.filter(call => call.action === 'status')).toHaveLength(4);
  test.stop();
});

it('never starts a history read when a delayed metadata reply lands after unsubscribe', async () => {
  const test = await setup('claude');
  let finish!: () => void;
  const wait = new Promise<void>(resolve => { finish = resolve; });
  const original = test.fixture.transport.request;
  test.fixture.transport.request = async <T,>(input: CliRequest) => {
    if (input.action === 'status') await wait;
    return original<T>(input);
  };
  test.changed({ runtime: true });
  await vi.advanceTimersByTimeAsync(80);
  test.stop();
  finish();
  await vi.advanceTimersByTimeAsync(300_000);
  expect(test.calls.map(call => call.action)).toEqual(['status', 'status']);
});

it('runs one queued refresh after a slow read and keeps an explicit full refresh', async () => {
  const test = await setup('gemini');
  let finish!: (history: CliHistory) => void;
  test.holdRead(new Promise(resolve => { finish = resolve; }));
  test.changed();
  await vi.advanceTimersByTimeAsync(80);
  void test.controller.refresh();
  test.changed();
  await vi.advanceTimersByTimeAsync(80);
  expect(test.calls.map(call => call.action)).toEqual(['read']);
  finish(test.controller.getSnapshot().history!);
  await vi.advanceTimersByTimeAsync(0);
  expect(test.calls.map(call => call.action)).toEqual(['read', 'list', 'list', 'read']);
  test.stop();
});

it('keeps reads single-flight, queues one follow-up and drops it when stopped', async () => {
  const test = await setup('claude');
  let finish!: (history: CliHistory) => void;
  test.holdRead(new Promise(resolve => { finish = resolve; }));
  test.changed();
  await vi.advanceTimersByTimeAsync(80);
  for (let index = 0; index < 4; index++) {
    test.changed();
    await vi.advanceTimersByTimeAsync(80);
  }
  expect(test.calls.map(call => call.action)).toEqual(['read']);
  test.stop();
  finish(test.controller.getSnapshot().history!);
  await vi.advanceTimersByTimeAsync(5000);
  expect(test.calls.map(call => call.action)).toEqual(['read']);
});

it('keeps existing messages visible while a follow-up is sent', async () => {
  const test = await setup('gemini');
  const histories: (CliHistory | null)[] = [];
  test.controller.subscribe(() => histories.push(test.controller.getSnapshot().history));
  expect(await test.controller.submit({ text: 'Follow-up', access: 'read-only' },
    { create: vi.fn(), send: vi.fn() })).toBe(true);
  expect(histories.length).toBeGreaterThan(0);
  expect(histories.every(Boolean)).toBe(true);
  expect(test.calls).toContainEqual(expect.objectContaining({ action: 'send', text: 'Follow-up' }));
  test.stop();
});

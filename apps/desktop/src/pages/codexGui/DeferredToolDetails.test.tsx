// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ToolDetailsContext, type ToolDetailsLoader } from '../../../../../shared/chat/DeferredToolDetails';
import { ActivityRow } from './ActivityRow';
import { ChatActivity } from '../../../../../shared/remote-chat/views/ChatActivity';
import { SideChatProcess } from '../../../../../shared/conversation/sideChat/SideChatProcess';
import type { Item } from '../../../../../shared/conversation/types';
import { withGuiToolWatch } from '../../../../../shared/remote-chat/toolUpdates';

let root: Root;
let container: HTMLDivElement;
const summary: Item = { id: 'command', type: 'commandExecution', status: 'inProgress', commandPreview: 'npm test',
  detailsRef: { threadId: 'chat', turnId: 'turn', itemId: 'command' } };
const full: Item = { id: 'command', type: 'commandExecution', command: 'npm test --all', aggregatedOutput: 'PASS: payload' };
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.useFakeTimers();
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true, addEventListener() {}, removeEventListener() {} })));
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals();
});
async function render(load: ToolDetailsLoader, mode = 'local', item = summary, active = true) {
  await act(async () => root.render(<ToolDetailsContext.Provider value={{ load, active }}>
    {mode === 'local' ? <ActivityRow item={item} text="" /> : <ChatActivity item={item} inline onOpen={() => {}} />}
  </ToolDetailsContext.Provider>));
}
async function toggle(mode: string, open = true) {
  await act(async () => {
    if (mode !== 'local') { container.querySelector('button')!.click(); return; }
    const node = container.querySelector('details')!;
    node.open = open; node.dispatchEvent(new Event('toggle'));
  });
}

it.each(['local', 'remote', 'web'])('%s legacy viewers read once when opened and never poll', async mode => {
  const load = vi.fn(async () => ({ item: full }));
  await render(load, mode);
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(load).not.toHaveBeenCalled();
  expect(container.textContent).not.toContain('PASS: payload');
  await toggle(mode);
  expect(load).toHaveBeenCalledExactlyOnceWith(summary.detailsRef);
  expect(container.textContent).toContain('PASS: payload');
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(load).toHaveBeenCalledTimes(1);
  await toggle(mode, false);
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(load).toHaveBeenCalledTimes(1);
  expect(container.textContent).not.toContain('PASS: payload');
});

it.each(['local', 'remote', 'web'])('%s subscribes only to an open item and detaches on hide, completion and collapse',
  async mode => {
    const load = vi.fn(async () => ({ item: full }));
    const stop = vi.fn();
    const receive: ((data: { item: Item }) => void)[] = [];
    withGuiToolWatch(load, (input, update) => {
      expect(input).toEqual({ operation: 'toolDetails', ...summary.detailsRef });
      receive.push(update as (data: { item: Item }) => void);
      return stop;
    });
    await render(load, mode);
    expect(receive).toHaveLength(0);
    await toggle(mode);
    expect(receive).toHaveLength(1);
    await act(async () => receive[0]({ item: full }));
    expect(container.textContent).toContain('PASS: payload');
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(load).not.toHaveBeenCalled();
    await render(load, mode, summary, false);
    expect(stop).toHaveBeenCalledTimes(1);
    await act(async () => receive[0]({ item: { ...full, aggregatedOutput: 'stale' } }));
    expect(container.textContent).not.toContain('stale');
    await render(load, mode);
    expect(receive).toHaveLength(2);
    await act(async () => receive[1]({ item: { ...full, aggregatedOutput: 'latest' } }));
    expect(container.textContent).toContain('latest');
    await toggle(mode, false);
    expect(stop).toHaveBeenCalledTimes(2);
    await toggle(mode);
    await act(async () => receive[2]({ item: { ...full, status: 'completed', aggregatedOutput: 'FINAL' } }));
    expect(container.textContent).toContain('FINAL');
    expect(stop).toHaveBeenCalledTimes(3);
    await act(async () => receive[2]({ item: full }));
    expect(container.textContent).toContain('FINAL');
    await toggle(mode, false);
    expect(stop).toHaveBeenCalledTimes(3);
    expect(load).not.toHaveBeenCalled();
  });

it('reads one legacy snapshot when a host declines immediately, then reads on completion only', async () => {
  const load = vi.fn(async () => ({ item: full }));
  const stop = vi.fn();
  withGuiToolWatch(load, (_input, _receive, unavailable) => { unavailable('legacy'); return stop; });
  await render(load); await toggle('local');
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  expect(stop).toHaveBeenCalledOnce();
  expect(load).toHaveBeenCalledOnce();
  await render(load, 'local', { ...summary, status: 'completed' });
  expect(load).toHaveBeenCalledTimes(2);
});

it('uses the pushed CLI history cursor, never a Codex watch, to refresh chunked output', async () => {
  const load = vi.fn(async () => ({ item: full }));
  const subscribe = vi.fn(() => () => {});
  withGuiToolWatch(load, subscribe);
  await render(load, 'local', { ...summary, cliDetailRevision: 'epoch-1' });
  await toggle('local');
  await render(load, 'local', { ...summary, cliDetailRevision: 'epoch-1' });
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  expect(load).toHaveBeenCalledTimes(1);
  await render(load, 'local', { ...summary, cliDetailRevision: 'epoch-2' });
  expect(load).toHaveBeenCalledTimes(2);
  expect(subscribe).not.toHaveBeenCalled();
});

it('serializes refreshes across completion and reloads the final result without keeping a timer', async () => {
  let resolve!: (value: { item: Item }) => void;
  const load = vi.fn(() => new Promise<{ item: Item }>(done => { resolve = done; }));
  await render(load); await toggle('local');
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(load).toHaveBeenCalledTimes(1);
  await render(load, 'local', { ...summary, status: 'completed' });
  expect(load).toHaveBeenCalledTimes(1);
  await act(async () => resolve({ item: full }));
  expect(load).toHaveBeenCalledTimes(2);
  await act(async () => resolve({ item: { ...full, aggregatedOutput: 'FINAL' } }));
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(load).toHaveBeenCalledTimes(2); expect(container.textContent).toContain('FINAL');
});

it('supports retry and suspends refreshes when the conversation is hidden', async () => {
  const load = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ item: full });
  await render(load); await toggle('local');
  expect(container.querySelector('[role="status"] button')).not.toBeNull();
  await act(async () => (container.querySelector('[role="status"] button') as HTMLButtonElement).click());
  expect(container.textContent).toContain('PASS: payload');
  await render(load, 'local', summary, false);
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(load).toHaveBeenCalledTimes(2);
  await render(load, 'local', summary, true);
  expect(load).toHaveBeenCalledTimes(3);
});

it('discards an old conversation response after switching to another item', async () => {
  let resolve!: (value: { item: Item }) => void;
  const load = vi.fn().mockImplementationOnce(() => new Promise<{ item: Item }>(done => { resolve = done; }))
    .mockResolvedValue({ item: { ...full, aggregatedOutput: 'NEW CONVERSATION' } });
  await render(load); await toggle('local');
  await render(load, 'local', { ...summary, detailsRef: { ...summary.detailsRef!, threadId: 'other' } });
  expect(container.textContent).toContain('NEW CONVERSATION');
  await act(async () => resolve({ item: full }));
  expect(container.textContent).not.toContain('PASS: payload');
  expect(container.textContent).toContain('NEW CONVERSATION');
});

it.each(['local', 'remote', 'web'])('%s reconciles a missed completion from details and keeps it after collapse',
  async mode => {
    const load = vi.fn(async () => ({ item: { ...full, status: 'failed', exitCode: 1, durationMs: 15_000 } }));
    await render(load, mode);
    await toggle(mode);
    const label = () => container.querySelector(mode === 'local' ? 'summary' : '.chat-activity')!;
    expect(label().textContent).toContain('运行失败');
    expect(container.querySelector('[data-status="inProgress"], .is-running')).toBeNull();
    expect(container.textContent).toContain('退出码');
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(load).toHaveBeenCalledTimes(1);
    await toggle(mode, false);
    expect(label().textContent).toContain('运行失败');
    await toggle(mode);
    expect(label().textContent).toContain('运行失败');
  });

it.each(['local', 'remote', 'web'])('%s keeps a successful detail result out of the running state', async mode => {
  const load = vi.fn(async () => ({ item: { ...full, status: 'completed', exitCode: 0 } }));
  await render(load, mode);
  await toggle(mode);
  const label = container.querySelector(mode === 'local' ? 'summary' : '.chat-activity')!;
  expect(label.textContent).toContain('已运行');
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(load).toHaveBeenCalledTimes(1);
});

it('keeps an inspected side command open across turn completion and releases hidden subscriptions', async () => {
  const load = vi.fn(async () => ({ item: full }));
  const stop = vi.fn();
  const updates: ((data: { item: Item }) => void)[] = [];
  withGuiToolWatch(load, (input, update) => {
    expect(input).toEqual({ operation: 'toolDetails', ...summary.detailsRef });
    updates.push(update as (data: { item: Item }) => void);
    return stop;
  });
  const draw = (status: string, active = true) => {
    const items = status === 'completed' ? [summary, { id: 'reply', type: 'agentMessage', text: 'ok' }] : [summary];
    return act(async () => root.render(<ToolDetailsContext.Provider value={{ load, active }}>
      <SideChatProcess items={[summary]} turn={{ id: 'turn', status, items }} />
    </ToolDetailsContext.Provider>));
  };
  await draw('inProgress');
  expect(updates).toHaveLength(0);
  await act(async () => container.querySelectorAll('button')[1].click());
  expect(updates).toHaveLength(1);
  await act(async () => updates[0]({ item: full }));
  await draw('inProgress', false);
  expect(stop).toHaveBeenCalledTimes(1);
  await draw('inProgress');
  await act(async () => updates[1]({ item: { ...full, status: 'failed', exitCode: -1 } }));
  await draw('completed');
  expect(container.textContent).toContain('运行失败');
  expect(container.textContent).toContain('PASS: payload');
  expect(stop).toHaveBeenCalledTimes(2);
  await act(async () => container.querySelector('button')!.click());
  expect(container.textContent).not.toContain('PASS: payload');
});

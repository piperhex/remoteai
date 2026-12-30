import { afterEach, expect, it, vi } from 'vitest';
import { GuiToolUpdates, TOOL_EVENT, TOOL_UNWATCH, TOOL_WATCH } from '../../../../shared/remote-chat/toolUpdates';
import { GIT_WORKFLOW } from '../../../../shared/remote-chat/gitExtras/protocol';
import { PROJECT_UNAVAILABLE } from '../../../../shared/remote-chat/projectComputer';
import { QUOTA_HISTORY_FORMAT } from '../../../../shared/remote-chat/tokenSummaryCodec';
import { publishClientUpdate } from '../../../../shared/realtime/topicStore';
import { ToolUpdateHost, toolRead } from './toolUpdates';
import { watchLocalGuiTool } from '../api/guiToolUpdates';
import { receiveProjectOperation } from './projectRelay';

vi.mock('../api/guiToolUpdates', () => ({ watchLocalGuiTool: vi.fn() }));
vi.mock('./projectRelay', () => ({ receiveProjectOperation: vi.fn() }));

const deviceId = '11111111-1111-1111-1111-111111111111';
const request = (operation: string, input?: Record<string, unknown>, watchId = 'one') => ({
  kind: 'request', id: 'rpc', method: 'request', body: { operation, watchId, input },
} as const);

afterEach(() => vi.useRealTimers());

const job = '35984e8a-f492-4848-93f8-fdf391286fcd';
const project = { operation: GIT_WORKFLOW, tool: 'sync', cwd: '', request: { action: 'projectStatus', job } };

it('only subscribes to a Git job handle and rejects writes or malformed identifiers', () => {
  expect(toolRead({ ...project, token: 'never-forward' }).body).toEqual(project);
  for (const input of [
    { ...project, tool: 'checks' }, { ...project, cwd: '  ' }, { ...project, cwd: 'a\0b' },
    ...[{ action: 'cancelProject', job }, { action: 'startProject', task: { kind: 'login' } },
      { action: 'projectStatus', job: 'x' }, { action: 'projectStatus', job, task: {} }, { action: 'snapshot' }]
      .map(request => ({ ...project, request })),
  ]) {
    expect(() => toolRead(input)).toThrow();
    expect(() => toolRead({ operation: 'agentProjectForward', deviceId, input })).toThrow();
  }
});

it.each(['local', 'agentProjectUi', 'agentProjectForward'])('relays %s Git events until a terminal reply', async route => {
  vi.useFakeTimers();
  const read = vi.fn(), send = vi.fn(async () => {}), detach = vi.fn();
  const watch = vi.fn((_input: object, _receive: (data: unknown) => void) => detach);
  vi.mocked(watchLocalGuiTool).mockImplementation(watch as typeof watchLocalGuiTool);
  vi.mocked(receiveProjectOperation).mockResolvedValue(project);
  const host = new ToolUpdateHost(read, send, undefined, watch);
  const input = route === 'local' ? project : { operation: route, deviceId, input: project,
    ...(route === 'agentProjectUi' && { identity: { userId: 'user', baseUrl: 'https://local' } }) };
  host.handle(request(TOOL_WATCH, input));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(read).not.toHaveBeenCalled();
  expect(watch).toHaveBeenCalledOnce();
  if (route === 'agentProjectUi') expect(receiveProjectOperation).toHaveBeenCalledWith(input);
  const [body, receive] = watch.mock.calls[0];
  expect(body).toEqual(route === 'agentProjectForward' ? input : project);
  const data = { kind: 'project', reply: { kind: 'verified' } };
  receive({ kind: 'project', reply: { kind: 'running', phase: 'starting' } });
  receive(data);
  await vi.advanceTimersByTimeAsync(0);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenLastCalledWith({ method: TOOL_EVENT, params: { watchId: 'one', data } });
  expect(detach).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
  receive(data);
  expect(send).toHaveBeenCalledTimes(2);
  host.close();
});

it('rejects project Git subscriptions before attaching when the destination identity is stale', async () => {
  vi.useFakeTimers();
  vi.mocked(watchLocalGuiTool).mockClear();
  vi.mocked(receiveProjectOperation).mockRejectedValueOnce(new Error(PROJECT_UNAVAILABLE));
  const send = vi.fn(async () => {});
  const host = new ToolUpdateHost(vi.fn(), send);
  host.handle(request(TOOL_WATCH, { operation: 'agentProjectUi', deviceId, input: project,
    identity: { userId: 'old', baseUrl: 'https://local' } }));
  await vi.advanceTimersByTimeAsync(0);
  expect(watchLocalGuiTool).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledExactlyOnceWith({ method: TOOL_EVENT, params: { watchId: 'one', unavailable: true } });
  host.close();
});

it('only admits read-only tool subscriptions and strips untrusted fields', () => {
  const rejected = [
    { operation: 'toolDetails', threadId: 'x', turnId: 't', itemId: '' },
    { operation: 'toolDetails', threadId: 'x', turnId: 't', itemId: '../other' },
    { operation: 'toolDetails', threadId: 'x', turnId: 't' },
    { operation: 'browserView', view: { kind: 'close', session: 'bad' } },
    { operation: 'browserView', view: { kind: 'page', tabId: 'missing-thread' } },
    { operation: 'guiBrowser', request: { command: { action: 'navigate' } } },
    { operation: 'claudeLogin', loginId: 'bad' },
    { operation: 'claudeAccounts', request: { action: 'submit' } },
    { operation: 'guiGitSettings', autoMessage: true },
    { operation: 'guiGitHistory', cwd: '/p', skip: 40 },
    { operation: 'guiTerminalWrite', id: 't', data: 'bad' },
    { operation: 'guiTaskReview', action: 'run', cwd: '/p' },
    { operation: 'guiGitWorkspace', request: { operation: 'create', cwd: '/p' } },
    { operation: GIT_WORKFLOW, tool: 'checks', cwd: '/p', request: { action: 'run' } },
    { operation: 'remoteDesktop', action: 'security', id: 'd', change: { lockOnDisconnect: true } },
    { operation: 'guiAndroidDisplayV1', request: { action: 'installAdb' } },
    { operation: 'agentProjectForward', deviceId, input: { operation: 'agentProjectForward',
      deviceId, input: { operation: 'guiGitChanges', cwd: '/p' } } },
    { operation: 'agentProjectUi', deviceId, input: { operation: 'guiGitChanges', cwd: '/p' } },
    { operation: 'agentProjectUi', deviceId, identity: { userId: 'user', baseUrl: 'https://local' },
      input: { operation: 'guiTerminalWrite', id: 't', data: 'bad' } },
    { operation: 'agentProjectForward', deviceId, input: { operation: 'guiGitSettings', autoMessage: true } },
    ...[0, 1.5, 53, '4'].map(weeks => ({ operation: 'tokenSummary', weeks })),
  ];
  for (const input of rejected) expect(() => toolRead(input)).toThrow();
  expect(toolRead({ operation: 'browserView', view: { kind: 'actions', tabId: 'tab', command: { action: 'remove' } } })
    .body).toEqual({ operation: 'browserView', view: { kind: 'actions', tabId: 'tab' } });
  const loginId = 'oauth_' + 'a'.repeat(32);
  expect(toolRead({ operation: 'claudeLogin', loginId, request: { action: 'submit' } }).body).toEqual({
    operation: 'claudeAccounts', request: { action: 'poll', loginId },
  });
  expect(toolRead({ operation: 'tokenSummary', weeks: 3 }).body).toEqual({
    operation: 'tokenSummary', weeks: 3, quotaHistoryFormat: QUOTA_HISTORY_FORMAT,
  });
  expect(toolRead({ operation: 'guiGitChanges', cwd: '/p', write: true }).body)
    .toEqual({ operation: 'guiGitChanges', cwd: '/p' });
  const target = { operation: 'toolDetails', threadId: 'x', turnId: 't', itemId: 'cmd' };
  expect(toolRead({ ...target, request: { operation: 'write' } }).body).toEqual(target);
});

it('allows 128 live watches per link, counts desktop watches and reuses released slots', async () => {
  vi.useFakeTimers();
  const read = vi.fn(async () => ({}));
  const host = new ToolUpdateHost(read, async () => {});
  const watch = (id: string) => host.handle(request(TOOL_WATCH, { operation: 'guiGitChanges', cwd: id }, id))?.data;
  const desktop = request(TOOL_WATCH, { operation: 'remoteDesktop', action: 'permissions' }, 'desktop');
  expect(host.handle(desktop)?.data).toEqual({ watching: true });
  for (let i = 1; i < 128; i++) expect(watch(`repo-${i}`)).toEqual({ watching: true });
  expect(watch('repo-1')).toEqual({ watching: true });
  expect(watch('extra')).toEqual({ watching: false });
  expect(read).toHaveBeenCalledTimes(128);
  host.handle(request(TOOL_UNWATCH, undefined, 'repo-1'));
  expect(watch('extra')).toEqual({ watching: true });
  expect(read).toHaveBeenCalledTimes(129);
  await vi.advanceTimersByTimeAsync(0);
  host.close();
  expect(vi.getTimerCount()).toBe(0);
});

it('deduplicates snapshots, honors the configured host period and releases the subscription', async () => {
  vi.useFakeTimers();
  const read = vi.fn(async () => ({ refreshSeconds: 2, value: 1 }));
  const send = vi.fn(async () => {});
  const host = new ToolUpdateHost(read, send);
  const watch = request(TOOL_WATCH, { operation: 'tokenSummary', weeks: 2 });
  expect(host.handle(watch)?.data).toEqual({ watching: true });
  host.handle(watch);
  await vi.advanceTimersByTimeAsync(1999);
  expect(read).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ method: TOOL_EVENT }));
  await vi.advanceTimersByTimeAsync(1);
  expect(read).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenCalledOnce();
  read.mockResolvedValue({ refreshSeconds: 2, value: 2 });
  await vi.advanceTimersByTimeAsync(2000);
  expect(send).toHaveBeenCalledTimes(2);
  expect(host.handle(request(TOOL_UNWATCH))?.data).toEqual({ watching: false });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(read).toHaveBeenCalledTimes(3);
});

it('coalesces official usage pushes during a read, suppresses stale data and detaches on unwatch', async () => {
  vi.useFakeTimers();
  let finish!: (value: { value: number }) => void;
  const read = vi.fn(async () => ({ value: 2 })).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const send = vi.fn(async () => {});
  const host = new ToolUpdateHost(read, send);
  const changed = () => publishClientUpdate('directories', { changed: ['official-usage'] });
  host.handle(request(TOOL_WATCH, { operation: 'tokenSummary', weeks: 2 }));
  changed(); changed();
  expect(read).toHaveBeenCalledOnce();
  finish({ value: 1 });
  await vi.advanceTimersByTimeAsync(0);
  expect(read).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenCalledExactlyOnceWith({
    method: TOOL_EVENT, params: { watchId: 'one', data: { value: 2 } },
  });
  publishClientUpdate('directories', { changed: ['workbooks'] });
  expect(read).toHaveBeenCalledTimes(2);
  changed();
  expect(read).toHaveBeenCalledTimes(3);
  host.handle(request(TOOL_UNWATCH));
  changed();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(read).toHaveBeenCalledTimes(3);
  expect(vi.getTimerCount()).toBe(0);
});

it('retains one cursor on the target PC, retries a failed local read and retires after exit', async () => {
  vi.useFakeTimers();
  const seen: number[] = [];
  const host = new ToolUpdateHost(async input => {
    seen.push((input.input as { cursor: number }).cursor);
    if (seen.length === 2) throw new Error('interrupted');
    return { found: true, cursor: seen.length, events: [{ type: seen.length === 3 ? 'exit' : 'output' }] };
  }, async () => {});
  const input = { operation: 'agentProjectUi', deviceId, identity: { userId: 'user', baseUrl: 'https://local' },
    input: { operation: 'guiTerminalRead', id: 't', cursor: 0 } };
  host.handle(request(TOOL_WATCH, input));
  await vi.advanceTimersByTimeAsync(5000);
  expect(seen).toEqual([0, 1, 1]);
  expect(vi.getTimerCount()).toBe(0);
});

it('retires a target terminal immediately if the project identity or plugin is no longer valid', async () => {
  vi.useFakeTimers();
  const send = vi.fn(async () => {}), read = vi.fn(async () => { throw new Error(PROJECT_UNAVAILABLE); });
  const host = new ToolUpdateHost(read, send);
  host.handle(request(TOOL_WATCH, { operation: 'agentProjectUi', deviceId,
    identity: { userId: 'old', baseUrl: 'https://local' }, input: { operation: 'guiTerminalRead', id: 't', cursor: 0 } }));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(read).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledExactlyOnceWith({ method: TOOL_EVENT, params: { watchId: 'one', unavailable: true } });
  expect(vi.getTimerCount()).toBe(0);
});

it('relays project snapshots without issuing any timed reads on the intermediate PC', async () => {
  vi.useFakeTimers();
  const read = vi.fn(), send = vi.fn(async () => {}), detach = vi.fn();
  const watch = vi.fn((_input: object, _receive: (data: unknown) => void) => detach);
  const host = new ToolUpdateHost(read, send, undefined, watch);
  const input = { operation: 'agentProjectForward', deviceId, input: { operation: 'guiGitChanges', cwd: '/p' } };
  host.handle(request(TOOL_WATCH, input));
  await vi.advanceTimersByTimeAsync(180_000);
  expect(read).not.toHaveBeenCalled();
  expect(watch).toHaveBeenCalledOnce();
  const [target, receive] = watch.mock.calls[0];
  expect(target).toEqual(input);
  receive({ revision: 1 }); receive({ revision: 2 }); receive({ revision: 3 });
  await vi.advanceTimersByTimeAsync(0);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenLastCalledWith({ method: TOOL_EVENT, params: { watchId: 'one', data: { revision: 3 } } });
  host.close();
  expect(detach).toHaveBeenCalledOnce();
  receive({ revision: 4 });
  expect(send).toHaveBeenCalledTimes(2);
});

it('retains every ordered terminal chunk and resumes a slow project viewer at the delivered cursor', async () => {
  vi.useFakeTimers();
  let release!: () => void;
  const cursors: number[] = [];
  const sent: number[] = [];
  const read = vi.fn(), detach = vi.fn();
  const watchers: Array<(data: unknown) => void> = [];
  const host = new ToolUpdateHost(read, async event => {
    sent.push((event.params.data as { cursor: number }).cursor);
    if (sent.length === 1) await new Promise<void>(resolve => { release = resolve; });
  }, undefined, (body, receive) => {
    watchers.push(receive);
    cursors.push((body.input as { cursor: number }).cursor);
    return detach;
  });
  host.handle(request(TOOL_WATCH, { operation: 'agentProjectForward', deviceId,
    input: { operation: 'guiTerminalRead', id: 't', cursor: 0 } }));
  for (let cursor = 1; cursor <= 9; cursor++) watchers[0]({ found: true, cursor, events: [{ type: 'output' }] });
  expect(detach).toHaveBeenCalledOnce();
  expect(sent).toEqual([1]);
  release();
  await vi.advanceTimersByTimeAsync(5000);
  expect(cursors).toEqual([0, 9]);
  watchers[0]({ found: true, cursor: 5, events: [] });
  watchers[1]({ found: true, cursor: 10, events: [{ type: 'exit' }] });
  await vi.advanceTimersByTimeAsync(5000);
  expect(sent).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  expect(detach).toHaveBeenCalledTimes(2);
  expect(read).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it('signals legacy terminal support only when the project target lacks the negotiated watch capability', async () => {
  vi.useFakeTimers();
  const send = vi.fn(async () => {}), read = vi.fn(), detach = vi.fn();
  const host = new ToolUpdateHost(read, send, undefined, (_body, _receive, unavailable) => {
    unavailable('legacy');
    return detach;
  });
  host.handle(request(TOOL_WATCH, { operation: 'agentProjectForward', deviceId,
    input: { operation: 'guiTerminalRead', id: 't', cursor: 0 } }));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(read).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledExactlyOnceWith({
    method: TOOL_EVENT, params: { watchId: 'one', unavailable: true, legacy: true },
  });
  expect(detach).toHaveBeenCalledOnce();
});

it('keeps simultaneous controllers on the same transport isolated', () => {
  const send = vi.fn(async (_body: Record<string, unknown>) => ({ watching: true }));
  const first = new GuiToolUpdates(send), second = new GuiToolUpdates(send);
  first.setConnected(true); second.setConnected(true);
  const firstReceiver = vi.fn(), secondReceiver = vi.fn();
  const stop = first.watch({ operation: 'guiTerminalList' }, firstReceiver, vi.fn());
  const dispose = second.watch({ operation: 'guiTerminalList' }, secondReceiver, vi.fn());
  const [one, two] = send.mock.calls.map(([body]) => body.watchId);
  expect(one).not.toEqual(two);
  const event = { watchId: two, data: 'second' };
  first.receive(event); second.receive(event);
  expect(firstReceiver).not.toHaveBeenCalled();
  expect(secondReceiver).toHaveBeenCalledWith('second');
  stop(); dispose();
});

it('resumes with a new id and ignores stale or detached subscriptions after reconnecting', async () => {
  const send = vi.fn(async (_body: Record<string, unknown>) => ({ watching: true }));
  const updates = new GuiToolUpdates(send);
  const receive = vi.fn();
  const unavailable = vi.fn();
  const lost = vi.fn();
  const input = { operation: 'guiTerminalRead', id: 'x', cursor: 0 };
  const stop = updates.watch(input, receive, unavailable, lost);
  expect(send).not.toHaveBeenCalled();
  updates.setConnected(true);
  const old = send.mock.calls[0][0].watchId;
  updates.receive({ watchId: old, data: 'first' });
  input.cursor = 7;
  updates.setConnected(false);
  expect(lost).toHaveBeenCalledOnce();
  updates.setConnected(true);
  expect(send.mock.calls.at(-1)?.[0].input).toEqual(input);
  const current = send.mock.calls.at(-1)![0].watchId;
  expect(current).not.toEqual(old);
  updates.receive({ watchId: old, data: 'stale' });
  updates.receive({ watchId: current, data: 'next' });
  stop();
  updates.receive({ watchId: current, data: 'late' });
  expect(receive.mock.calls).toEqual([['first'], ['next']]);
  expect(unavailable).not.toHaveBeenCalled();
  expect(send).toHaveBeenLastCalledWith({ operation: TOOL_UNWATCH, watchId: current });
});

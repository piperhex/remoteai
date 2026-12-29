// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createGitBridge } from '../../../../shared/git/native/bridge';
import { createDocumentClient } from '../../../../shared/git/native/client';
import { parseDocumentMessage } from '../../../../shared/git/native/protocol';
import { useGitJournal } from '../../../../shared/git/workspace/activity';
import { GIT_WORKFLOW } from '../../../../shared/remote-chat/gitExtras/protocol';
import type { SyncClient, SyncResponse } from '../../../../shared/remote-chat/gitExtras/sync';
import { useGitProjectJob } from '../../../../shared/remote-chat/gitExtras/useGitProjectJob';
import type { GitClient } from '../../../../shared/remote-chat/gitTypes';
import { createGuiToolsClient } from '../../../../shared/remote-chat/guiTools';
import { createAsyncGitFixture } from '../../../../shared/remote-chat/testing/gitFixture';
import { getGuiToolWatch, GuiToolUpdates, TOOL_UNWATCH, TOOL_WATCH, withGuiToolWatch } from '../../../../shared/remote-chat/toolUpdates';

const id = '369e42bc-5b21-437e-a73c-79c6f209e541';
const project = (reply: Extract<SyncResponse, { kind: 'project' }>['reply']): SyncResponse => ({ kind: 'project', reply });
const started = project({ kind: 'started', job: id });
const progress = project({ kind: 'running', phase: 'receiving', percent: 33 });
const verified = project({ kind: 'verified' });
const status = { operation: GIT_WORKFLOW, tool: 'sync', cwd: '', request: { action: 'projectStatus', job: id } };
const login = { kind: 'login', provider: 'github', server: 'https://github.com', token: 'private' } as const;
let root: Root;
let job: ReturnType<typeof useGitProjectJob>;
let sync: SyncClient;
const result = vi.fn();

function Fixture({ client, journal }: { client: GitClient; journal: boolean }) {
  const log = useGitJournal(client, '/repo');
  sync = (journal ? log.client.sync : client.sync)!;
  job = useGitProjectJob(sync, result);
  return null;
}
const render = (client: GitClient, journal = false) => act(async () =>
  root.render(<Fixture client={client} journal={journal} />));
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  result.mockReset();
  root = createRoot(document.createElement('div'));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('subscribes once without credentials and reconnects to the same job without another start or timer', async () => {
  const requests: Record<string, unknown>[] = [];
  const updates = new GuiToolUpdates(async body => { requests.push(body); return { watching: true }; });
  updates.setConnected(true);
  const calls: object[] = [];
  const client = createGuiToolsClient(async <T,>(body: object) => {
    calls.push(body);
    return started as T;
  }, undefined, undefined, undefined, updates.watch).git;
  await render(client);
  await act(async () => { job.start('', login); job.start('', login); });
  expect(requests[0]).toEqual({ operation: TOOL_WATCH, watchId: expect.any(String), input: status });
  const first = requests[0].watchId;
  await act(async () => updates.receive({ watchId: first, data: project({ kind: 'running', phase: 'starting', code: 'CODE' }) }));
  expect(job.running?.progress.code).toBe('CODE');
  await render(client);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(requests).toHaveLength(1);
  updates.setConnected(false);
  updates.setConnected(true);
  const next = requests[2].watchId;
  expect(next).not.toBe(first);
  expect(requests[2].input).toEqual(status);
  await act(async () => updates.receive({ watchId: first, data: verified }));
  expect(result).not.toHaveBeenCalled();
  const data = project({ kind: 'repositories', username: 'user', session: 'account', items: [], more: false });
  await act(async () => { updates.receive({ watchId: next, data }); updates.receive({ watchId: next, data }); });
  expect(job.busy).toBe(false);
  expect(result).toHaveBeenCalledOnce();
  expect(requests.at(-1)).toEqual({ operation: TOOL_UNWATCH, watchId: next });
  expect(calls).toEqual([{ ...status, request: { action: 'startProject', task: login } }]);
});

it('preserves the journal subscription on rerenders, cancels once and waits for the final event', async () => {
  const request = vi.fn<SyncClient>(async (_, input) => input.action === 'startProject' ? started : progress);
  let emit!: (data: SyncResponse) => void;
  const stop = vi.fn();
  const client: GitClient = { ...createAsyncGitFixture(), sync: withGuiToolWatch(request, (_, receive) => {
    emit = receive as typeof emit;
    return stop;
  }) };
  await render(client, true);
  const original = sync;
  await act(async () => job.start('/repo', { kind: 'clone', recursive: false, remember: false,
    connection: { url: 'https://example.org/repo.git', identity: { method: 'system' } } }));
  await act(async () => emit(progress));
  await render(client, true);
  expect(sync).toBe(original);
  expect(job.running?.progress.percent).toBe(33);
  expect(request).toHaveBeenCalledOnce();
  await act(async () => { job.cancel(); job.cancel(); });
  expect(job.running?.cancelling).toBe(true);
  expect(request).toHaveBeenLastCalledWith('/repo', { action: 'cancelProject', job: id });
  expect(request).toHaveBeenCalledTimes(2);
  await act(async () => emit(project({ kind: 'failed', message: 'client.gitProject.cancelled' })));
  expect(job.cancelled).toBe(true);
  expect(stop).toHaveBeenCalledOnce();
  await act(async () => emit(verified));
  expect(result).not.toHaveBeenCalled();
});

it('cancels a delayed start only on its original host when the client changes', async () => {
  let resolve!: (reply: SyncResponse) => void;
  const first = vi.fn<SyncClient>(() => new Promise(done => { resolve = done; }));
  const second = vi.fn<SyncClient>();
  await render({ ...createAsyncGitFixture(), sync: first });
  await act(async () => job.start('', login));
  await render({ ...createAsyncGitFixture(), sync: second });
  await act(async () => resolve(started));
  expect(first).toHaveBeenLastCalledWith('', { action: 'cancelProject', job: id });
  expect(first).toHaveBeenCalledTimes(2);
  expect(second).not.toHaveBeenCalled();
  expect(job.busy).toBe(false);
});

it.each(['finished', 'running', 'unavailable'])('queries a legacy host once when %s', async state => {
  const request = vi.fn<SyncClient>(async (_, input) => input.action === 'startProject' ? started
    : state === 'finished' ? verified : progress);
  const stop = vi.fn();
  if (state === 'unavailable') withGuiToolWatch(request, (_, _receive, unavailable) => {
    unavailable('legacy'); unavailable(); return stop;
  });
  await render({ ...createAsyncGitFixture(), sync: request });
  await act(async () => job.start('', login));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(request.mock.calls.map(([, input]) => input.action)).toEqual(['startProject', 'projectStatus']);
  expect(job.busy).toBe(false);
  if (state === 'finished') expect(result).toHaveBeenCalledOnce();
  else expect(job.error).toBe('client.gitProject.interrupted');
  if (state === 'unavailable') expect(stop).toHaveBeenCalledOnce();
});

it('uses a completed result once when an older browser host rejects the watch asynchronously', async () => {
  const registration = vi.fn(async (_body: Record<string, unknown>) => ({ watching: false }));
  const updates = new GuiToolUpdates(registration);
  updates.setConnected(true);
  const request = vi.fn<SyncClient>(async (_, input) => input.action === 'startProject' ? started : verified);
  await render({ ...createAsyncGitFixture(), sync: withGuiToolWatch(request, updates.watch) });
  await act(async () => job.start('', login));
  updates.setConnected(false);
  updates.setConnected(true);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(registration.mock.calls.map(([input]) => input.operation)).toEqual([TOOL_WATCH, TOOL_UNWATCH]);
  expect(request.mock.calls.map(([, input]) => input.action)).toEqual(['startProject', 'projectStatus']);
  expect(result).toHaveBeenCalledExactlyOnceWith({ kind: 'verified' }, login);
  expect(job.error).toBe('');
  expect(job.busy).toBe(false);
});

it('sends one cancellation after an early click and ignores its delayed acknowledgement after completion', async () => {
  let acknowledge!: (data: SyncResponse) => void;
  let emit!: (data: SyncResponse) => void;
  const request = vi.fn<SyncClient>(async (_, input) =>
    input.action === 'startProject' ? started : new Promise<SyncResponse>(resolve => { acknowledge = resolve; }));
  const stop = vi.fn();
  withGuiToolWatch(request, (_, receive) => { emit = receive as typeof emit; return stop; });
  await render({ ...createAsyncGitFixture(), sync: request });
  await act(async () => { job.start('', login); job.cancel(); });
  expect(job.running?.cancelling).toBe(true);
  expect(request.mock.calls.map(([, input]) => input.action)).toEqual(['startProject', 'cancelProject']);
  await act(async () => emit(project({ kind: 'failed', message: 'client.gitProject.cancelled' })));
  await act(async () => acknowledge(verified));
  expect(job.cancelled).toBe(true);
  expect(result).not.toHaveBeenCalled();
  expect(stop).toHaveBeenCalledOnce();
});

it('relays only scoped read subscriptions across the native Git document and detaches on unmount', async () => {
  const stop = vi.fn(), watches: object[] = [];
  const request = vi.fn<SyncClient>(async (_, input) => input.action === 'startProject' ? started : progress);
  const client = { ...createAsyncGitFixture(), sync: withGuiToolWatch(request, (body, receive) => {
    watches.push(body);
    (receive as (data: SyncResponse) => void)(progress);
    return stop;
  }) };
  const bridge = createGitBridge(client, '/repo', {
    copy: vi.fn(), downloadPatch: vi.fn(), savePatch: vi.fn(), loadPatch: vi.fn(),
  });
  const state = { active: true, connected: true };
  const view = createDocumentClient(raw => {
    const call = parseDocumentMessage(raw);
    if (call?.type === 'request') void bridge(call, state).then(view.receive);
    if (call?.type === 'watch' || call?.type === 'unwatch') bridge.observe(call, state, view.receive);
  });
  const watch = getGuiToolWatch(view.client.sync!)!;
  const rejected = vi.fn();
  for (const input of [{ ...status, cwd: '/other' }, { ...status, cwd: '/repo', request: { ...status.request, task: login } },
    { ...status, cwd: '/repo', request: { action: 'cancelProject', job: id } }]) watch(input, vi.fn(), rejected);
  expect(rejected).toHaveBeenCalledTimes(3);
  await render(view.client, true);
  await act(async () => job.start('/repo', { kind: 'test', connection: {
    url: 'https://example.org/repo.git', identity: { method: 'system' } } }));
  expect(watches).toEqual([{ ...status, cwd: '/repo' }]);
  expect(job.running?.progress.percent).toBe(33);
  await act(async () => root.render(null));
  expect(stop).toHaveBeenCalledOnce();
  expect(request.mock.calls.map(([, input]) => input.action)).toEqual(['startProject', 'cancelProject']);
  bridge.close();
});

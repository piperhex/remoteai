// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createGitBridge } from '../../../../shared/git/native/bridge';
import { createDocumentClient } from '../../../../shared/git/native/client';
import { parseDocumentMessage } from '../../../../shared/git/native/protocol';
import { useGitJournal } from '../../../../shared/git/workspace/activity';
import { ChatController } from '../../../../shared/remote-chat/client/controller';
import { useProjectSwitch } from '../../../../shared/remote-chat/client/useProjectSwitch';
import { GIT_WORKFLOW } from '../../../../shared/remote-chat/gitExtras/protocol';
import type { SyncClient, SyncResponse } from '../../../../shared/remote-chat/gitExtras/sync';
import { useGitProject } from '../../../../shared/remote-chat/gitExtras/useGitProject';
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
const clone = { kind: 'clone', recursive: true, remember: false,
  connection: { url: 'https://example.org/repo.git', identity: { method: 'system' } } } as const;
const cancelled = project({ kind: 'failed', message: 'client.gitProject.cancelled' });
const read = { action: 'projectStatus', job: id };
const cancel = { action: 'cancelProject', job: id };
let root: Root;
let job: ReturnType<typeof useGitProjectJob>;
let sync: SyncClient;
const result = vi.fn();

function Fixture({ client, journal, connected }: { client: GitClient; journal: boolean; connected: boolean }) {
  const log = useGitJournal(client, '/repo');
  sync = (journal ? log.client.sync : client.sync)!;
  job = useGitProjectJob(sync, result, connected);
  return null;
}
const render = (client: GitClient, journal = false, connected = true) => act(async () =>
  root.render(<Fixture client={client} journal={journal} connected={connected} />));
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
  expect(job.busy).toBe(state !== 'finished');
  if (state === 'finished') expect(result).toHaveBeenCalledOnce();
  else {
    expect(job.error).toBe('');
    expect(job.running).toMatchObject({ manual: true, refreshing: false, progress: { percent: 33 } });
    await act(async () => { job.start('', login); job.cancel(); job.cancel(); });
    expect(job.running?.cancelling).toBe(true);
    expect(request).toHaveBeenCalledTimes(3);
    expect(request).toHaveBeenLastCalledWith('', cancel);
    request.mockResolvedValueOnce(cancelled);
    await act(async () => job.refresh());
    expect(request).toHaveBeenLastCalledWith('', read);
    expect(job.cancelled).toBe(true);
    expect(job.busy).toBe(false);
    expect(result).not.toHaveBeenCalled();
  }
  if (state === 'unavailable') expect(stop).toHaveBeenCalledOnce();
});

it('retains a legacy clone after status or cancellation fails and resumes by ID on reconnect', async () => {
  const request = vi.fn<SyncClient>().mockResolvedValueOnce(started)
    .mockRejectedValueOnce(new Error('network down: private'))
    .mockResolvedValueOnce(progress)
    .mockRejectedValueOnce(new Error('timeout'))
    .mockResolvedValueOnce(progress)
    .mockResolvedValueOnce(cancelled);
  const client = { ...createAsyncGitFixture(), sync: request };
  await render(client);
  await act(async () => job.start('/repo', clone));
  expect(job.running).toMatchObject({ action: 'clone', manual: true, refreshing: false,
    interruption: 'client.gitProject.interrupted' });
  expect(job.error).toBe('');
  await render(client, false, false);
  expect(job.running?.interruption).toBe('client.settings.disconnectedReconnectToCheckTheResult');
  expect(job.connected).toBe(false);
  await act(async () => { job.refresh(); job.cancel(); });
  await vi.advanceTimersByTimeAsync(300_000);
  await act(async () => job.start('/other', login));
  expect(request).toHaveBeenCalledTimes(2);
  await render(client);
  expect(job.running).toMatchObject({ interruption: undefined, progress: { percent: 33 } });
  await act(async () => { job.cancel(); job.cancel(); });
  expect(job.running).toMatchObject({ interruption: 'client.gitProject.interrupted', cancelling: false });
  await act(async () => job.refresh());
  await act(async () => job.cancel());
  expect(job.cancelled).toBe(true);
  expect(request.mock.calls).toEqual([
    ['/repo', { action: 'startProject', task: clone }],
    ['/repo', read], ['/repo', read], ['/repo', cancel], ['/repo', read], ['/repo', cancel],
  ]);
});

it('keeps a disconnected sign-in accessible without directing the user to a project directory', async () => {
  const request = vi.fn<SyncClient>().mockResolvedValueOnce(started)
    .mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(progress).mockResolvedValueOnce(cancelled);
  const client = { ...createAsyncGitFixture(), sync: request };
  await render(client);
  await act(async () => job.start('', login));
  expect(job.running?.interruption).toBe('client.settings.disconnectedReconnectToCheckTheResult');
  await render(client, false, false);
  await render(client);
  expect(job.running?.interruption).toBeUndefined();
  expect(job.running?.progress).toMatchObject({ percent: 33 });
  await act(async () => job.cancel());
  expect(request.mock.calls).toEqual([
    ['', { action: 'startProject', task: login }], ['', read], ['', read], ['', cancel],
  ]);
  expect(job.cancelled).toBe(true);
});

it('coalesces clicks and reconnects during an outstanding legacy read and delivers completion once', async () => {
  let resolve!: (value: SyncResponse) => void;
  const created = { kind: 'created', cwd: '/repo', saveFailed: false } as const;
  const request = vi.fn<SyncClient>().mockResolvedValueOnce(started)
    .mockImplementationOnce(() => new Promise(done => { resolve = done; }))
    .mockResolvedValueOnce(project(created));
  const client = { ...createAsyncGitFixture(), sync: request };
  await render(client);
  await act(async () => { job.start('/repo', clone); job.start('/repo', clone); });
  expect(job.running?.refreshing).toBe(true);
  await act(async () => { job.refresh(); job.refresh(); });
  await render(client, false, false);
  await render(client);
  expect(request).toHaveBeenCalledTimes(2);
  await act(async () => resolve(progress));
  await act(async () => job.refresh());
  expect(job.busy).toBe(false);
  expect(request.mock.calls).toEqual([
    ['/repo', { action: 'startProject', task: clone }], ['/repo', read], ['/repo', read],
  ]);
  expect(result).toHaveBeenCalledExactlyOnceWith(created, clone);
});

it.each(['throws', 'incompatible response'])('keeps the job until expiry if watch fails (%s)', async failure => {
  const request = vi.fn<SyncClient>().mockResolvedValueOnce(started).mockResolvedValueOnce(progress)
    .mockRejectedValueOnce(new Error('client.gitProject.expired'));
  withGuiToolWatch(request, (_, receive) => {
    if (failure === 'throws') throw new Error('legacy');
    (receive as (reply: SyncResponse) => void)({ kind: 'done' });
    return () => {};
  });
  await render({ ...createAsyncGitFixture(), sync: request });
  await act(async () => job.start('/repo', clone));
  expect(job.running?.manual).toBe(true);
  await act(async () => job.refresh());
  expect(job.busy).toBe(false);
  expect(job.error).toBe('client.gitProject.expired');
  await act(async () => { job.refresh(); job.cancel(); });
  expect(request).toHaveBeenCalledTimes(3);
});

it('ignores a late legacy status after cancellation and never sends the handle to another host', async () => {
  let resolve!: (value: SyncResponse) => void;
  const first = vi.fn<SyncClient>().mockResolvedValueOnce(started)
    .mockImplementationOnce(() => new Promise(done => { resolve = done; })).mockResolvedValueOnce(cancelled);
  const second = vi.fn<SyncClient>();
  await render({ ...createAsyncGitFixture(), sync: first });
  await act(async () => job.start('/repo', clone));
  await render({ ...createAsyncGitFixture(), sync: second });
  await act(async () => resolve(verified));
  expect(first).toHaveBeenLastCalledWith('/repo', cancel);
  expect(second).not.toHaveBeenCalled();
  expect(result).not.toHaveBeenCalled();
  expect(job.busy).toBe(false);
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

it('delivers a legacy checkout that finished in the background only after its picker resumes', async () => {
  let finish!: (reply: SyncResponse) => void;
  const created = { kind: 'created', cwd: '/repo', saveFailed: false } as const;
  const request = vi.fn<SyncClient>().mockResolvedValueOnce(started)
    .mockImplementationOnce(() => new Promise(done => { finish = done; }));
  const client = { ...createAsyncGitFixture(), sync: request };
  await render(client);
  await act(async () => job.start('/repo', clone));
  await render(client, false, false);
  await act(async () => finish(project(created)));
  expect(job.busy).toBe(true);
  expect(result).not.toHaveBeenCalled();
  await render(client);
  expect(result).toHaveBeenCalledExactlyOnceWith(created, clone);
  expect(job.busy).toBe(false);
  expect(request.mock.calls).toEqual([['/repo', { action: 'startProject', task: clone }], ['/repo', read]]);
});

it('pauses registration during a delayed start and rejects stale watch events after resume', async () => {
  let finish!: (reply: SyncResponse) => void;
  const request = vi.fn<SyncClient>().mockImplementationOnce(() => new Promise(done => { finish = done; }));
  const observers: { emit: (reply: SyncResponse) => void; reject: () => void }[] = [];
  const client = { ...createAsyncGitFixture(), sync: withGuiToolWatch(request, (_, emit, reject) => {
    observers.push({ emit: emit as (reply: SyncResponse) => void, reject });
    return () => {};
  }) };
  await render(client);
  await act(async () => job.start('/repo', clone));
  await render(client, false, false);
  await act(async () => finish(started));
  expect(observers).toHaveLength(0);
  await render(client);
  await render(client, false, false);
  await render(client);
  expect(observers).toHaveLength(2);
  await act(async () => { observers[0].reject(); observers[0].emit(verified); observers[1].emit(progress); });
  expect(request).toHaveBeenCalledOnce();
  expect(result).not.toHaveBeenCalled();
  expect(job.running?.progress.percent).toBe(33);
  await act(async () => observers[1].emit(verified));
  expect(result).toHaveBeenCalledOnce();
});

it('keeps a suspended mobile picker until its project changes', async () => {
  const controller = new ChatController(() => ({ start() {}, stop() {}, request: vi.fn() }));
  const state = controller.snapshot();
  Object.assign(state, { ready: true, draftProject: { cwd: '/repo', label: 'Repo' } });
  const request = vi.fn<SyncClient>().mockResolvedValueOnce(started).mockResolvedValueOnce(progress)
    .mockResolvedValueOnce(progress).mockResolvedValueOnce(cancelled);
  let picker!: ReturnType<typeof useProjectSwitch>;
  let model!: ReturnType<typeof useGitProject>;
  function Sheet() {
    model = useGitProject({ ...picker.gitJob, sync: request, cwd: picker.cwd, choose: picker.choose,
      load: controller.loadProjectDirectories, close: picker.close });
    return null;
  }
  function Picker({ active }: { active: boolean }) {
    picker = useProjectSwitch({ state, controller, active, pickerActive: true });
    return picker.showGit ? <Sheet /> : null;
  }
  const draw = (active: boolean) => act(async () => root.render(<Picker active={active} />));
  await draw(true);
  await act(async () => picker.git());
  await act(async () => model.job.start('/clone', clone));
  await draw(false);
  expect(picker.showGit).toBe(true);
  expect(request).toHaveBeenCalledTimes(2);
  await draw(true);
  expect(model.job.running?.progress.percent).toBe(33);
  expect(request).toHaveBeenCalledTimes(3);
  await draw(false);
  Object.assign(state, { draftProject: { cwd: '/other', label: 'Other' } });
  await draw(false);
  await draw(true);
  expect(picker.showGit).toBe(false);
  expect(request.mock.calls).toEqual([
    ['/clone', { action: 'startProject', task: clone }],
    ['/clone', read], ['/clone', read], ['/clone', cancel],
  ]);
});

function nativeDocument(client: GitClient) {
  const bridge = createGitBridge(client, '/repo', {
    copy: vi.fn(), downloadPatch: vi.fn(), savePatch: vi.fn(), loadPatch: vi.fn(),
  });
  const state = { active: true, connected: true };
  const view = createDocumentClient(raw => {
    const call = parseDocumentMessage(raw);
    if (call?.type === 'request') void bridge(call, state).then(view.receive);
    if (call?.type === 'watch' || call?.type === 'unwatch') bridge.observe(call, state, view.receive);
  });
  return { bridge, state, view };
}

it('resumes a legacy URL test from native settings on its allowed root and cancels by the original ID', async () => {
  const request = vi.fn<SyncClient>().mockResolvedValueOnce(started).mockResolvedValueOnce(progress)
    .mockResolvedValueOnce(progress).mockResolvedValueOnce(cancelled);
  const { bridge, state, view } = nativeDocument({ ...createAsyncGitFixture(), sync: request, watch: undefined });
  let model!: ReturnType<typeof useGitProject>;
  function Setup() {
    model = useGitProject({ sync: view.client.sync, cwd: '/repo', connected: state.active, choose: result });
    return null;
  }
  await act(async () => root.render(<Setup />));
  await act(async () => model.changeUrl(clone.connection.url));
  await act(async () => model.test());
  expect(model.job.running).toMatchObject({ manual: true, progress: { percent: 33 } });
  state.active = false;
  bridge.close();
  await act(async () => root.render(<Setup />));
  await act(async () => model.job.refresh());
  await vi.advanceTimersByTimeAsync(300_000);
  expect(request).toHaveBeenCalledTimes(2);
  state.active = true;
  await act(async () => root.render(<Setup />));
  await act(async () => model.job.cancel());
  expect(request.mock.calls).toEqual([
    ['/repo', { action: 'startProject', task: { kind: 'test', connection: clone.connection } }],
    ['/repo', read], ['/repo', read], ['/repo', cancel],
  ]);
  expect(model.job.cancelled).toBe(true);
  bridge.close();
});

it('relays only scoped native subscriptions, resumes the original job and detaches on unmount', async () => {
  const stop = vi.fn(), watches: object[] = [];
  const request = vi.fn<SyncClient>(async (_, input) => input.action === 'startProject' ? started : progress);
  const client = { ...createAsyncGitFixture(), sync: withGuiToolWatch(request, (body, receive) => {
    watches.push(body);
    (receive as (data: SyncResponse) => void)(progress);
    return stop;
  }) };
  const { bridge, state, view } = nativeDocument(client);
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
  state.active = false;
  bridge.close();
  await render(view.client, true, false);
  expect(stop).toHaveBeenCalledOnce();
  expect(request).toHaveBeenCalledOnce();
  state.active = true;
  await render(view.client, true);
  await render(view.client, true);
  expect(watches).toEqual([{ ...status, cwd: '/repo' }, { ...status, cwd: '/repo' }]);
  await act(async () => root.render(null));
  expect(stop).toHaveBeenCalledTimes(2);
  expect(request.mock.calls.map(([, input]) => input.action)).toEqual(['startProject', 'cancelProject']);
  bridge.close();
});

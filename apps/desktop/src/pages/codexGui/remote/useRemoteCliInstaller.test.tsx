// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createGuiToolsClient, type RemoteCliStatus } from '../../../../../../shared/remote-chat/guiTools';
import { useRemoteCliInstaller } from '../../../../../../shared/conversation/remote/useRemoteCliInstaller';

const request = vi.fn();
const client = createGuiToolsClient(request);
function pushedStatus(initial: RemoteCliStatus) {
  let push!: (status: RemoteCliStatus) => void;
  const stop = vi.fn();
  let first = true;
  const tools = createGuiToolsClient(request, undefined, undefined, undefined, (input, receive) => {
    expect(input).toEqual({ operation: 'guiCliStatus' });
    push = receive as (status: RemoteCliStatus) => void;
    if (first) { first = false; push(initial); }
    return stop;
  });
  return { tools, emit: (value: RemoteCliStatus) => act(async () => push(value)), stop };
}
let installer: ReturnType<typeof useRemoteCliInstaller>;
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
function Fixture({ active = true, tools = client }: { active?: boolean; tools?: typeof client }) {
  installer = useRemoteCliInstaller(tools, active); return null;
}
const status: RemoteCliStatus = { version: '0.155.0', installing: false, progress: null, error: '' };
beforeEach(() => {
  vi.useFakeTimers(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); request.mockReset();
  host = document.createElement('div'); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('does not send a new operation to a host missing the policy field', async () => {
  request.mockResolvedValue(status);
  await act(async () => root.render(<Fixture />));
  await act(async () => { expect(await installer.setPolicy({ mode: 'paused' })).toBe(false); });
  expect(request).toHaveBeenCalledExactlyOnceWith({ operation: 'guiCliStatus' });
});

it('discards a late policy response after switching computers', async () => {
  let finish!: (value: RemoteCliStatus) => void;
  const slow = new Promise<RemoteCliStatus>(resolve => { finish = resolve; });
  const previous = { ...status, policy: { mode: 'automatic' as const } };
  request.mockImplementation(async ({ operation }) => operation === 'guiCliSetPolicy' ? slow : previous);
  await act(async () => root.render(<Fixture />));
  let changed!: Promise<boolean>;
  await act(async () => { changed = installer.setPolicy({ mode: 'paused' }); });
  const other = { ...previous, version: '0.160.0' };
  const tools = createGuiToolsClient(vi.fn().mockResolvedValue(other));
  await act(async () => root.render(<Fixture tools={tools} />));
  await act(async () => {
    finish({ ...previous, policy: { mode: 'paused' } });
    expect(await changed).toBe(false);
  });
  expect(installer).toMatchObject({ ...other, savingPolicy: false });
});

it('follows a remote pin until it is active, without requesting a latest-version update', async () => {
  const policy = { mode: 'pinned' as const, version: '0.150.0' };
  let current: RemoteCliStatus = { ...status, policy: { mode: 'paused' } };
  request.mockImplementation(async ({ operation }) => {
    if (operation === 'guiCliSetPolicy') current = { ...current, installing: true, targetVersion: policy.version };
    if (operation === 'guiCliVersions') return { versions: [policy.version], hasMore: false };
    return current;
  });
  const host = pushedStatus(current);
  await act(async () => root.render(<Fixture tools={host.tools} />));
  expect((await installer.versions(0)).versions).toEqual([policy.version]);
  await act(async () => { expect(await installer.setPolicy(policy)).toBe(true); });
  expect(installer).toMatchObject({ installing: true, targetVersion: policy.version });
  expect(request).toHaveBeenCalledWith({ operation: 'guiCliSetPolicy', policy });
  current = { ...status, policy, version: policy.version, release: null };
  await host.emit(current);
  expect(installer).toMatchObject(current);
  await act(async () => { await installer.check(); await installer.install(); });
  expect(request.mock.calls.map(([body]) => body.operation)).not.toContain('guiCliInstall');
  expect(request.mock.calls.map(([body]) => body.operation)).not.toContain('guiCliRelease');
});

it('does not overlap slow status reads and cancels refreshes while inactive', async () => {
  let finish!: (value: RemoteCliStatus) => void;
  request.mockImplementation(() => new Promise<RemoteCliStatus>(resolve => { finish = resolve; }));
  await act(async () => root.render(<Fixture />));
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(request).toHaveBeenCalledOnce();
  await act(async () => root.render(<Fixture active={false} />));
  await act(async () => { finish(status); await vi.advanceTimersByTimeAsync(30_000); });
  expect(request).toHaveBeenCalledOnce(); expect(installer.checked).toBe(false);
});

it('checks and installs on the remote computer and follows progress until completion', async () => {
  let installing = false;
  request.mockImplementation(async ({ operation }) => {
    if (operation === 'guiCliRelease') return { version: '0.156.0', size: 100 };
    if (operation === 'guiCliInstall') installing = true;
    return { ...status, installing, progress: installing ? { downloaded: 50, total: 100, phase: 'downloading' } : null };
  });
  const host = pushedStatus(status);
  await act(async () => root.render(<Fixture tools={host.tools} />));
  await act(async () => installer.check());
  await act(async () => installer.install());
  await host.emit({ ...status, installing: true, progress: { downloaded: 50, total: 100, phase: 'downloading' } });
  expect(request).toHaveBeenCalledWith({ operation: 'guiCliInstall', version: '0.156.0' });
  expect(installer.installing).toBe(true); expect(installer.progress?.downloaded).toBe(50);
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(request.mock.calls.map(([body]) => body.operation)).not.toContain('guiCliStatus');
  await host.emit({ ...status, version: '0.156.0' });
  expect(installer.installing).toBe(false);
});

it('observes host updates and retains the completed release after automatic installation', async () => {
  const release = { version: '0.156.0', size: 100, ready: false };
  const host = pushedStatus({ ...status, release });
  await act(async () => root.render(<Fixture tools={host.tools} />));
  expect(installer.release).toEqual(release);
  expect(request.mock.calls.every(([body]) => body.operation === 'guiCliStatus')).toBe(true);
  await host.emit({ ...status, release: { ...release, ready: true } });
  expect(installer.release?.ready).toBe(true);
  await host.emit({ ...status, version: release.version, release: null });
  expect(installer.version).toBe(release.version);
  expect(installer.release?.version).toBe(installer.version);
  await act(async () => installer.install());
  expect(request.mock.calls.every(([body]) => body.operation === 'guiCliStatus')).toBe(true);
});

it('ignores identical snapshots, including during fallback reads, without hiding progress', async () => {
  const sample: RemoteCliStatus = { ...status, installing: true, release: { version: '0.156.0', size: 100 },
    progress: { downloaded: 50, total: 100, phase: 'downloading' } };
  let push!: (value: RemoteCliStatus) => void;
  let fallback!: () => void;
  const tools = createGuiToolsClient(request, undefined, undefined, undefined, (_input, receive, unavailable) => {
    push = receive as (value: RemoteCliStatus) => void;
    fallback = unavailable;
    return () => {};
  });
  let finish!: (value: RemoteCliStatus) => void;
  request.mockImplementation(() => new Promise<RemoteCliStatus>(resolve => { finish = resolve; }));
  await act(async () => root.render(<Fixture tools={tools} />));
  await act(async () => push(sample));
  const initial = installer;
  await act(async () => fallback());
  await act(async () => push(structuredClone(sample)));
  expect(installer).toBe(initial);
  await act(async () => finish(status));
  expect(installer.progress?.downloaded).toBe(50);
  await act(async () => push({ ...sample, progress: { ...sample.progress!, downloaded: 75 } }));
  expect(installer.progress?.downloaded).toBe(75);
  request.mockRejectedValueOnce(new Error('offline'));
  await act(async () => fallback());
  expect(installer.readable).toBe(false);
  await act(async () => push({ ...sample, progress: { ...sample.progress!, downloaded: 75 } }));
  expect(installer.readable).toBe(true);
});

it('does not let an older status read erase a manually discovered update', async () => {
  const release = { version: '0.156.0', size: 100 };
  let finish!: (value: RemoteCliStatus) => void;
  request.mockImplementation(({ operation }) => operation === 'guiCliRelease' ? Promise.resolve(release)
    : new Promise<RemoteCliStatus>(resolve => { finish = resolve; }));
  await act(async () => root.render(<Fixture />));
  await act(async () => installer.check());
  await act(async () => finish({ ...status, release: null }));
  expect(installer.release).toEqual(release);
});

it('clears a withdrawn pending update instead of preserving an installable stale release', async () => {
  const host = pushedStatus({ ...status, release: { version: '0.156.0', size: 100 } });
  await act(async () => root.render(<Fixture tools={host.tools} />));
  await host.emit({ ...status, release: null });
  expect(installer.release).toBeNull();
  await act(async () => installer.install());
  expect(request.mock.calls.every(([body]) => body.operation === 'guiCliStatus')).toBe(true);
});

it('ignores a stale subscription after an update check and stops watching when inactive', async () => {
  const release = { version: '0.156.0', size: 100 };
  let push!: (data: RemoteCliStatus) => void;
  const stop = vi.fn();
  const tools = createGuiToolsClient(request, undefined, undefined, undefined, (_body, receive) => {
    push = receive as (status: RemoteCliStatus) => void;
    return stop;
  });
  await act(async () => root.render(<Fixture tools={tools} />));
  await act(async () => push(status));
  const stale = push;
  request.mockResolvedValue(release);
  await act(async () => installer.check());
  await act(async () => stale({ ...status, release: null }));
  expect(installer.release).toEqual(release);
  expect(stop).toHaveBeenCalledOnce();
  await act(async () => root.render(<Fixture active={false} tools={tools} />));
  expect(stop).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenCalledExactlyOnceWith({ operation: 'guiCliRelease' });
});

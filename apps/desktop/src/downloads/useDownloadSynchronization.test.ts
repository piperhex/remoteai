import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DownloadSnapshot } from '../../../../shared/downloads/backend';
import { connectDownloadSynchronization } from './useDownloadSynchronization';
import { nativeDownloadSynchronization, receiveDownloadSnapshot } from './nativeSynchronization';

const host = vi.hoisted(() => ({
  hosted: true, invoke: vi.fn(), refresh: vi.fn(), receiveHostSnapshot: vi.fn(), off: vi.fn(), claimRevision: 0,
  failures: 0,
  deliver: undefined as ((update: object) => void) | undefined,
  connect: undefined as ((id?: string) => void) | undefined,
}));
vi.mock('../../../../shared/downloads/manager', () => ({ downloadManager: host }));
vi.mock('../../../../shared/platform/localBackend', () => ({
  hasLocalBackend: true, get isHostedWebApp() { return host.hosted; }, invoke: host.invoke,
}));
vi.mock('./nativeApi', () => ({ downloadClientId: 'client' }));
vi.mock('../../../../shared/conversation/webEvents', async importOriginal => {
  const { HostedEventsUnavailable } = await importOriginal<typeof import('../../../../shared/conversation/webEvents')>();
  return {
    HostedEventsUnavailable,
    subscribeGuiEvent: async (event: string, receive: (update: object) => void) => {
      expect(event).toBe('download-snapshot');
      if (host.failures > 0) { host.failures--; throw new HostedEventsUnavailable(true); }
      host.deliver = receive;
      return host.off;
    },
    observeHostedConnection: (connect: (id?: string) => void) => { host.connect = connect; return host.off; },
  };
});

const snapshot: DownloadSnapshot = { tasks: [], activeIds: [], pauseIds: [] };
const settle = () => vi.advanceTimersByTimeAsync(0);
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  host.hosted = true;
  host.failures = 0;
  host.connect = undefined;
  host.claimRevision = 0;
  host.invoke.mockResolvedValue(undefined);
  host.receiveHostSnapshot.mockResolvedValue(undefined);
  host.refresh.mockResolvedValue(undefined);
});
afterEach(() => { vi.useRealTimers(); });

it('recovers a failed initial handshake without repeating the bootstrap read', async () => {
  host.failures = 2;
  const stop = connectDownloadSynchronization();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(host.refresh).toHaveBeenCalledOnce();
  expect(host.invoke).not.toHaveBeenCalled();
  host.connect!('recovered');
  await vi.advanceTimersByTimeAsync(60_000);
  expect(host.invoke).toHaveBeenCalledExactlyOnceWith('set_download_watch',
    expect.objectContaining({ connectionId: 'recovered', enabled: true }));
  expect(host.refresh).toHaveBeenCalledOnce();
  stop!();
  await settle();
  expect(vi.getTimerCount()).toBe(0);
});

it('registers once per authenticated connection and discards stale updates after reconnect', async () => {
  const stop = connectDownloadSynchronization();
  await settle();
  expect(host.invoke).not.toHaveBeenCalled();
  host.connect!('first');
  await vi.advanceTimersByTimeAsync(120_000);
  expect(host.invoke).toHaveBeenCalledTimes(1);
  const first = host.invoke.mock.calls[0][1];
  expect(first).toMatchObject({ client: 'client', enabled: true, connectionId: 'first' });
  host.deliver!({ watchId: first.watchId, snapshot, browsers: [] });
  host.connect!();
  host.claimRevision = 5;
  host.connect!('second');
  await settle();
  expect(host.invoke).toHaveBeenCalledTimes(2);
  const second = host.invoke.mock.calls[1][1];
  expect(second.watchId).not.toBe(first.watchId);
  host.deliver!({ watchId: first.watchId, snapshot, browsers: [] });
  host.deliver!({ watchId: second.watchId, snapshot, browsers: [] });
  expect(host.receiveHostSnapshot).toHaveBeenCalledTimes(2);
  expect(host.receiveHostSnapshot.mock.calls.map(([, revision]) => revision)).toEqual([0, 5]);
  expect(host.refresh).not.toHaveBeenCalled();
  stop!();
  await settle();
  expect(host.invoke).toHaveBeenLastCalledWith('set_download_watch', { ...second, enabled: false });
  expect(host.off).toHaveBeenCalledTimes(2);
});

it('performs a single bootstrap when the local host predates subscriptions', async () => {
  host.hosted = false;
  host.invoke.mockRejectedValueOnce(new Error('unsupported'));
  const stop = connectDownloadSynchronization();
  await vi.advanceTimersByTimeAsync(180_000);
  expect(host.refresh).toHaveBeenCalledTimes(1);
  expect(host.invoke).toHaveBeenCalledTimes(1);
  stop!();
  await settle();
});

it('waits for a pushed release without issuing repeated pause requests', async () => {
  host.invoke.mockResolvedValueOnce(false);
  const complete = vi.fn();
  const wait = nativeDownloadSynchronization.pause('task').then(complete);
  receiveDownloadSnapshot({ ...snapshot, activeIds: ['task'] }, null);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(host.invoke).toHaveBeenCalledTimes(1);
  expect(complete).not.toHaveBeenCalled();
  receiveDownloadSnapshot(snapshot, []);
  await wait;
  expect(complete).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it('handles a release received before the pause acknowledgement', async () => {
  host.invoke.mockImplementationOnce(async () => { receiveDownloadSnapshot(snapshot, null); return false; });
  await nativeDownloadSynchronization.pause('task');
  expect(host.invoke).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

import { afterEach, expect, it, vi } from 'vitest';
import { MappingSync, type MappingDocument } from '../../../../../../shared/port-mapping/sync';
import { PortForwardingService } from '../../../../../../shared/port-mapping/service';
import type { MappingSyncEnvironment } from '../../../../../../shared/port-mapping/syncEnvironment';
import { clearClientUpdates, publishClientUpdate } from '../../../../../../shared/realtime/topicStore';

const cleanup: (() => void)[] = [];
const flush = async () => { for (let count = 0; count < 50; count++) await Promise.resolve(); };
afterEach(() => { cleanup.splice(0).forEach(stop => stop()); clearClientUpdates(); vi.useRealTimers(); });
const mapping = { id: 'one', remoteHost: '127.0.0.1', remotePort: 80, localPort: 8080 };

function fixture(pushed = false) {
  vi.useFakeTimers();
  let state = { online: true, foreground: true };
  const listeners = new Set<() => void>();
  const environment: MappingSyncEnvironment = {
    snapshot: () => state,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
  const setState = (patch: Partial<typeof state>) => {
    state = { ...state, ...patch }; listeners.forEach(listener => listener());
  };
  const scope = pushed ? JSON.stringify(['server', 'account', 'pc']) : 'fixture';
  const values = new Map<string, string>([['codex-port-mapping-sync:' + scope, '{}']]);
  let remote: MappingDocument = { revision: 0, mappings: [] };
  const exchange = vi.fn(async (input?: MappingDocument) => {
    if (input && input.revision === remote.revision) {
      remote = { revision: remote.revision + 1, mappings: structuredClone(input.mappings) };
      return { ...remote, accepted: true };
    }
    return structuredClone(remote);
  });
  const service = new PortForwardingService({ openResource: async () => 'resource',
    closeResource: async () => {}, link: async () => ({ type: 'done' }) }, [], {
    createId: () => 'local', enabledIds: [],
    createTunnel: () => ({ resolve: async () => '', close: async () => {} }),
  });
  const sync = new MappingSync(service, { scope, environment, exchange,
    storage: { getItem: key => values.get(key) ?? null, setItem: (key, value) => { values.set(key, value); } },
  });
  const stop = sync.start(); cleanup.push(stop, service.dispose);
  return { service, sync, exchange, setState, stop, values, listeners,
    setRemote: (mappings: MappingDocument['mappings']) => { remote = { revision: remote.revision + 1, mappings }; } };
}

it('uses retained and live snapshots without fetching on activity or visibility transitions', async () => {
  publishClientUpdate('port-mappings', { devices: { pc: { revision: 1, mappings: [mapping] } } });
  const current = fixture(true); await flush();
  expect(current.service.snapshot()[0]).toMatchObject({ id: 'one', enabled: false, status: 'stopped' });
  await current.service.start('one'); await flush();
  current.setState({ foreground: false });
  await vi.advanceTimersByTimeAsync(600_000);
  current.setState({ foreground: true });
  await current.service.stop('one'); await flush();
  expect(current.exchange).not.toHaveBeenCalled();
  publishClientUpdate('port-mappings', { devices: { pc: { revision: 2, mappings: [] } } });
  publishClientUpdate('port-mappings', { devices: { pc: { revision: 1, mappings: [mapping] } } });
  await flush();
  expect(current.service.snapshot()).toEqual([]);
});

it('uses the pushed revision for a local edit and retries a conflict with the returned document', async () => {
  const current = fixture(true);
  publishClientUpdate('port-mappings', { devices: {} });
  current.setRemote([mapping]);
  current.service.save({ remotePort: 5000, localPort: 5500 }); await flush();
  expect(current.exchange.mock.calls.map(([input]) => input?.revision)).toEqual([0, 1]);
  expect(current.service.snapshot().map(item => item.id).sort()).toEqual(['local', 'one']);
  expect(current.sync.isSynced()).toBe(true);
});

it('performs a single startup read only when the WS service is unavailable', async () => {
  const current = fixture(true); await flush();
  expect(current.exchange).not.toHaveBeenCalled();
  publishClientUpdate('unavailable', true);
  publishClientUpdate('unavailable', true);
  await vi.advanceTimersByTimeAsync(600_000);
  expect(current.exchange).toHaveBeenCalledOnce();
});

it('unblocks queued edits on an unsupported mapping topic and reuses one legacy read for later writes', async () => {
  const current = fixture(true);
  current.service.save({ remotePort: 80, localPort: 8080 });
  await flush();
  expect(current.exchange).not.toHaveBeenCalled();
  publishClientUpdate('port-mappings', null);
  await flush();
  expect(current.sync.isSynced()).toBe(true);
  publishClientUpdate('releases', {});
  publishClientUpdate('port-mappings', null);
  publishClientUpdate('unavailable', true);
  current.service.save({ remotePort: 81, localPort: 8081 });
  await vi.advanceTimersByTimeAsync(600_000);
  expect(current.exchange.mock.calls.map(([doc]) => doc?.revision)).toEqual([undefined, 0, 1]);
  expect(current.sync.isSynced()).toBe(true);
});

it('retains the topic bootstrap for later devices and lets a live snapshot win a read race', async () => {
  publishClientUpdate('port-mappings', null);
  publishClientUpdate('releases', {});
  const current = fixture(true);
  expect(current.exchange).toHaveBeenCalledOnce();
  publishClientUpdate('port-mappings', { devices: { pc: { revision: 4, mappings: [mapping] } } });
  publishClientUpdate('port-mappings', null);
  await flush();
  expect(current.service.snapshot().map(entry => entry.id)).toEqual(['one']);
  expect(current.exchange).toHaveBeenCalledOnce();
  const later = fixture(true);
  await flush();
  expect(later.exchange).not.toHaveBeenCalled();
  expect(later.service.snapshot().map(entry => entry.id)).toEqual(['one']);
});

it('persists edits while offline and uploads immediately on network recovery', async () => {
  const current = fixture(); await flush();
  current.setState({ online: false }); current.exchange.mockClear();
  current.service.save({ remotePort: 80, localPort: 8080 }); await flush();
  await vi.advanceTimersByTimeAsync(360_000);
  expect(current.exchange).not.toHaveBeenCalled();
  expect(JSON.parse(current.values.get('codex-port-mapping-sync:fixture')!)).toHaveProperty('local');
  current.setState({ online: true }); await flush();
  expect(current.exchange).toHaveBeenCalledTimes(2);
  expect(current.sync.isSynced()).toBe(true);
});

it('does not retry a failed read on a timer', async () => {
  const current = fixture(); await flush();
  current.exchange.mockRejectedValue(new Error('offline'));
  await current.sync.refresh(); current.exchange.mockClear();
  await vi.advanceTimersByTimeAsync(600_000);
  expect(current.exchange).not.toHaveBeenCalled();
});

it('keeps one request in flight and follows up promptly with edits made during that request', async () => {
  const current = fixture(); await flush();
  let finish!: (value: MappingDocument) => void;
  current.exchange.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const inFlight = current.sync.refresh();
  current.exchange.mockClear();
  current.service.save({ remotePort: 80, localPort: 8080 });
  current.setState({ foreground: false }); current.setState({ foreground: true });
  await vi.advanceTimersByTimeAsync(300_000);
  expect(current.exchange).not.toHaveBeenCalled();
  finish({ revision: 0, mappings: [] }); await inFlight; await flush();
  expect(current.sync.isSynced()).toBe(true);
  expect(current.exchange.mock.calls.filter(([input]) => input)).toHaveLength(1);
});

it('ignores a pre-disposal reply after restarting the same sync instance and removes timers/listeners', async () => {
  const current = fixture(); await flush();
  let finish!: (value: MappingDocument) => void;
  current.exchange.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const inFlight = current.sync.refresh();
  current.stop();
  const stop = current.sync.start(); cleanup.push(stop);
  finish({ revision: 99, mappings: [mapping] }); await inFlight; await flush();
  expect(current.service.snapshot()).toEqual([]);
  stop(); current.exchange.mockClear();
  await vi.advanceTimersByTimeAsync(300_000);
  expect(current.exchange).not.toHaveBeenCalled();
  expect(current.listeners.size).toBe(0);
});

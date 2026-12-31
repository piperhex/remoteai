// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { InboxUnread } from '../../../../shared/mailbox/inboxUnread';
import { clientUpdateSnapshot, subscribeClientUpdate } from '../../../../shared/realtime/topicStore';
import { startDesktopClientUpdates } from './clientUpdates';
import { watchLocalGuiTool } from './guiToolUpdates';

const host = vi.hoisted(() => ({
  listeners: new Map<string, (value: unknown) => void>(), invoke: vi.fn(),
  connection: undefined as undefined | ((id?: string) => void),
}));
vi.mock('../../../../shared/platform/localBackend', () => ({
  hasLocalBackend: true, isHostedWebApp: true, invoke: host.invoke,
}));
vi.mock('../../../../shared/conversation/webEvents', () => ({
  subscribeGuiEvent: async (name: string, receive: (value: unknown) => void) => {
    host.listeners.set(name, receive);
    return () => { host.listeners.delete(name); };
  },
  observeHostedConnection: (receive: (id?: string) => void) => {
    host.connection = receive; receive('socket-1');
    return () => { host.connection = undefined; };
  },
}));
vi.mock('./backend', () => ({ includeBaseCurrency: (value: unknown) => value }));
vi.mock('../utils/currencyDisplay', () => ({ validCurrency: () => true }));
vi.mock('../utils/tokenCost', () => ({ refreshTokenCostCurrencyRate: vi.fn() }));
vi.mock('../utils/tokenCostPresets', () => ({ applyTokenCostPresets: () => true }));

const scope = { baseUrl: 'https://example.test', userId: 'one' };
const update = (sequence: number, topic: string, data: unknown = null) => ({ ...scope, sequence, topic, data });
const emit = (data: unknown) => host.listeners.get('cloud-client-update')!(data);
const stops: (() => void)[] = [];
beforeEach(() => {
  host.invoke.mockReset().mockResolvedValue([]);
  vi.useFakeTimers();
});
afterEach(() => {
  stops.splice(0).forEach(stop => stop());
  vi.useRealTimers();
  expect(host.listeners.size).toBe(0);
});

it('orders late replay per topic, rejects old fallback/reset, and only reconciles on reconnect', async () => {
  let finish!: (data: unknown[]) => void;
  host.invoke.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const reports = vi.fn(), fallback = vi.fn();
  stops.push(subscribeClientUpdate('announcement', reports), subscribeClientUpdate('unavailable', fallback),
    startDesktopClientUpdates(scope));
  await vi.advanceTimersByTimeAsync(0);
  emit(update(8, 'announcement', 'live'));
  finish([update(1, 'reset'), update(2, 'unavailable'), update(3, 'announcement', 'stale'), update(5, 'faqs', [])]);
  await vi.advanceTimersByTimeAsync(600_000);
  expect(host.invoke).toHaveBeenCalledExactlyOnceWith('get_cloud_client_updates');
  expect(fallback).not.toHaveBeenCalled();
  expect(reports).toHaveBeenCalledExactlyOnceWith('live');
  expect(clientUpdateSnapshot('faqs')).toEqual([]);
  expect(clientUpdateSnapshot('announcement')).toBe('live');
  host.invoke.mockResolvedValue([update(8, 'announcement', 'duplicate'), update(9, 'faqs', ['restored'])]);
  host.listeners.get('hosted-events-restored')!(undefined);
  await vi.advanceTimersByTimeAsync(0);
  expect(clientUpdateSnapshot('faqs')).toEqual(['restored']);
  expect(reports).toHaveBeenCalledOnce();
  emit(update(10, 'reset'));
  emit(update(9, 'announcement', 'before reset'));
  expect(clientUpdateSnapshot('announcement')).toBeUndefined();
});

it('ignores other identities and secret-bearing topics and invalidates late frames on logout', async () => {
  const inbox = new InboxUnread(vi.fn());
  const secrets = vi.fn();
  stops.push(subscribeClientUpdate('accounts', secrets), subscribeClientUpdate('providers', secrets));
  const stop = startDesktopClientUpdates(scope, inbox);
  await vi.advanceTimersByTimeAsync(0);
  const late = host.listeners.get('cloud-client-update')!;
  emit({ ...update(1, 'devices', ['wrong']), userId: 'two' });
  emit({ ...update(2, 'devices', ['wrong']), baseUrl: 'https://other.test' });
  emit(update(3, 'accounts', { credential: 'invalid' }));
  emit(update(4, 'providers', { key: 'invalid' }));
  emit(update(5, 'mailbox', { counts: { id: 3 } }));
  emit(update(6, 'mailbox', { counts: { id: -1 } }));
  expect(secrets).not.toHaveBeenCalled();
  expect(clientUpdateSnapshot('devices')).toBeUndefined();
  expect(inbox.snapshot()).toBe(3);
  emit(update(7, 'devices', ['own']));
  expect(clientUpdateSnapshot('devices')).toEqual(['own']);
  stop();
  late(update(8, 'devices', ['late']));
  expect(clientUpdateSnapshot('devices')).toBeUndefined();
  stops.push(startDesktopClientUpdates({ ...scope, userId: null }));
  emit({ ...update(9, 'devices', ['anonymous']), userId: null });
  expect(clientUpdateSnapshot('devices')).toBeUndefined();
});

it('handles unsupported hosts once and retires the fallback marker after a live snapshot', async () => {
  const fallback = vi.fn();
  stops.push(subscribeClientUpdate('unavailable', fallback), startDesktopClientUpdates(scope));
  emit(update(1, 'unavailable'));
  emit(update(2, 'unavailable'));
  expect(fallback).toHaveBeenCalledOnce();
  expect(clientUpdateSnapshot('unavailable')).toBeNull();
  emit(update(3, 'announcement', 'online'));
  expect(clientUpdateSnapshot('unavailable')).toBeUndefined();
  await vi.advanceTimersByTimeAsync(120_000);
  expect(fallback).toHaveBeenCalledOnce();
});

it('retires an old tab immediately, reloads the real identity once and ignores late private views', async () => {
  const reload = vi.fn(async () => {});
  stops.push(startDesktopClientUpdates(scope, undefined, reload));
  await vi.advanceTimersByTimeAsync(0);
  emit(update(5, 'devices', ['old']));
  emit({ ...update(6, 'invalidated'), userId: null, baseUrl: '' });
  expect(clientUpdateSnapshot('devices')).toBeUndefined();
  emit(update(5, 'devices', ['old']));
  emit({ ...update(7, 'reset'), userId: 'new' });
  emit({ ...update(8, 'devices', ['new']), userId: 'new' });
  emit(update(9, 'devices', ['late']));
  expect(clientUpdateSnapshot('devices')).toBeUndefined();
  expect(reload).toHaveBeenCalledOnce();
  emit(update(10, 'reset'));
  emit(update(11, 'devices', ['own']));
  expect(clientUpdateSnapshot('devices')).toEqual(['own']);
  emit({ ...update(8, 'invalidated'), userId: null, baseUrl: '' });
  expect(reload).toHaveBeenCalledOnce();
  expect(clientUpdateSnapshot('devices')).toEqual(['own']);
});

it('recovers a missed server switch from replay without adopting the server identity in the frame', async () => {
  const reload = vi.fn(async () => {});
  stops.push(startDesktopClientUpdates(scope, undefined, reload));
  await vi.advanceTimersByTimeAsync(0);
  emit(update(3, 'port-mappings', { devices: ['old'] }));
  host.invoke.mockResolvedValue([{ ...update(4, 'reset'), baseUrl: 'https://other.test' },
    { ...update(5, 'port-mappings', { devices: ['other'] }), baseUrl: 'https://other.test' }]);
  host.listeners.get('hosted-events-restored')!(undefined);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(reload).toHaveBeenCalledExactlyOnceWith();
  expect(clientUpdateSnapshot('port-mappings')).toBeUndefined();
});

it('accepts lower sequence numbers only after host restart and drops the previous pending replay', async () => {
  let finish!: (data: unknown[]) => void;
  host.invoke.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  stops.push(startDesktopClientUpdates(scope));
  await vi.advanceTimersByTimeAsync(0);
  emit(update(100, 'announcement', 'old'));
  emit(update(101, 'devices', ['old']));
  host.invoke.mockResolvedValue([update(1, 'reset'), update(2, 'announcement', 'new')]);
  host.listeners.get('hosted-events-restored')!({ restarted: true });
  await vi.advanceTimersByTimeAsync(0);
  finish([update(102, 'announcement', 'delayed'), update(103, 'devices', ['delayed'])]);
  await vi.advanceTimersByTimeAsync(0);
  expect(clientUpdateSnapshot('announcement')).toBe('new');
  expect(clientUpdateSnapshot('devices')).toBeUndefined();
  expect(host.invoke).toHaveBeenCalledTimes(2);
});

it('registers private watches again on a fresh socket and ignores the previous socket id', async () => {
  const receive = vi.fn(), disconnected = vi.fn(), unavailable = vi.fn();
  const stop = watchLocalGuiTool({ operation: 'proxySessions' }, receive, unavailable, disconnected);
  await vi.advanceTimersByTimeAsync(0);
  const first = host.invoke.mock.calls[0][1];
  expect(first.connectionId).toBe('socket-1');
  const send = host.listeners.get('gui-tool-updated')!;
  send({ watchId: first.watchId, data: 'one' });
  host.connection!(undefined);
  expect(disconnected).toHaveBeenCalledOnce();
  host.connection!('socket-2');
  const second = host.invoke.mock.calls[1][1];
  expect(second.watchId).not.toBe(first.watchId);
  send({ watchId: first.watchId, data: 'stale' });
  send({ watchId: second.watchId, data: 'two' });
  stop();
  send({ watchId: second.watchId, data: 'closed' });
  await vi.advanceTimersByTimeAsync(600_000);
  expect(receive.mock.calls).toEqual([['one'], ['two']]);
  expect(host.invoke).toHaveBeenCalledTimes(3);
  expect(host.invoke).toHaveBeenLastCalledWith('set_gui_tool_watch',
    { watchId: second.watchId, connectionId: 'socket-2', input: null });
  expect(host.connection).toBeUndefined();
  expect(unavailable).not.toHaveBeenCalled();
});

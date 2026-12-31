import { afterEach, expect, it, vi } from 'vitest';
import { ServiceOperations } from './operations';
import { parseGuiAccountsSnapshot } from '../../../shared/remote-chat/guiAccounts';
import { DEFAULT_SETTINGS } from '../../../shared/remote-desktop/protocol';
import { TOOL_EVENT, TOOL_UNWATCH, TOOL_WATCH } from '../../../shared/remote-chat/toolUpdates';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
afterEach(() => { invoke.mockReset(); vi.useRealTimers(); });

it('provides a valid unavailable account snapshot when the service takes over from the desktop', async () => {
  const operations = new ServiceOperations();
  const handshake = await operations.execute({ kind: 'request', id: 'connect', method: 'connect' }, 'phone');
  expect(handshake.data).toMatchObject({ desktopOnly: true, guiToolWatchV1: true });
  const response = await operations.execute({ kind: 'request', id: 'accounts', method: 'request',
    body: { operation: 'guiAccountsRead' } }, 'phone');
  expect(response.error).toBeUndefined();
  expect(response.data).toEqual({ selection: { kind: 'none' }, choices: [], running: false });
  expect(parseGuiAccountsSnapshot(response.data)).toEqual(response.data);
  const selection = await operations.execute({ kind: 'request', id: 'select', method: 'request',
    body: { operation: 'guiAccountSelect', selection: { kind: 'account', id: 'unavailable' } } }, 'phone');
  expect(selection.error).toBeDefined();
  operations.release();
});

it('binds service subscriptions to the authenticated owner, using only native worker calls', async () => {
  vi.useFakeTimers();
  const service = new ServiceOperations();
  const alice = vi.fn(async () => {}), bob = vi.fn(async () => {});
  const expiresAt = Date.now() + 10_000;
  const candidate = { candidate: 'candidate:1', sdpMid: '0' };
  const commands: Record<string, unknown> = {
    remote_desktop_permissions: { enabled: true, control: true }, remote_desktop_system_permissions: null,
    remote_desktop_stream_available: true, remote_desktop_open: { id: 'worker', platform: 'windows' },
    remote_desktop_stream_open: { sdp: 'offer' }, remote_desktop_renew: null,
    remote_desktop_stream_status: { closed: false }, remote_desktop_stream_signal: { candidates: [candidate] },
    remote_desktop_stream_close: null,
  };
  invoke.mockImplementation(async (command: string) => {
    if (!(command in commands)) throw new Error(command);
    return commands[command];
  });
  service.desktop.register('alice', [], expiresAt);
  service.desktop.register('bob', [], expiresAt);
  service.attach('alice', alice);
  service.attach('bob', bob);
  let serial = 0;
  const rpc = (owner: string, body: unknown) => service.execute({ kind: 'request',
    id: String(++serial), method: 'request', body }, owner);
  const desktop = { operation: 'remoteDesktop', id: 'view' };
  const watch = (input: unknown, watchId = 'same') => ({ operation: TOOL_WATCH, watchId, input });
  const ice = watch({ ...desktop, action: 'iceCandidates' });
  const opened = await rpc('alice', { ...desktop, action: 'open', settings: DEFAULT_SETTINGS });
  expect(opened.data).toMatchObject({ sdp: 'offer' });
  expect(invoke).toHaveBeenCalledWith('remote_desktop_renew', { id: 'worker', expiresAt });
  expect(invoke).toHaveBeenCalledWith('remote_desktop_stream_status', { id: 'worker' });
  for (const input of [{ operation: 'guiTerminalRead', id: 't', cursor: 0 },
    { ...desktop, action: 'signal', candidates: [] }, { ...desktop, action: 'privacy', enabled: true },
    { ...desktop, action: 'security', change: { muteHost: true } },
    { ...desktop, action: 'iceCandidates', answer: 'forged' }]) {
    expect((await rpc('alice', watch(input)))?.data).toEqual({ watching: false });
  }
  expect((await rpc('alice', ice)).data).toEqual({ watching: true });
  await rpc('bob', { operation: TOOL_UNWATCH, watchId: 'same' });
  await rpc('bob', ice);
  await vi.advanceTimersByTimeAsync(500);
  expect(alice).toHaveBeenCalledExactlyOnceWith({ method: TOOL_EVENT,
    params: { watchId: 'same', data: { candidates: [candidate] } } });
  expect(bob).toHaveBeenCalledExactlyOnceWith({ method: TOOL_EVENT, params: { watchId: 'same', unavailable: true } });
  const signals = () => invoke.mock.calls.filter(([command]) => command === 'remote_desktop_stream_signal');
  expect(signals()).toHaveLength(3);
  expect(signals()[0][1]).toEqual({ request: { operation: 'remoteDesktop', id: 'worker', action: 'signal', candidates: [] } });
  await rpc('bob', watch({ operation: 'remoteDesktop', action: 'permissions' }, 'permission'));
  await vi.advanceTimersByTimeAsync(0);
  expect(bob).toHaveBeenLastCalledWith({ method: TOOL_EVENT, params: { watchId: 'permission', data: { required: null } } });
  service.release('alice');
  await vi.advanceTimersByTimeAsync(3000);
  expect(signals()).toHaveLength(3);
  expect(invoke).toHaveBeenCalledWith('remote_desktop_stream_close', { id: 'worker' });
  expect(invoke.mock.calls.filter(([command]) => command === 'remote_desktop_permissions')).toHaveLength(2);
  service.release();
  expect(vi.getTimerCount()).toBe(0);
});

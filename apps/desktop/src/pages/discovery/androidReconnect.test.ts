// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG, oriented } from '../../../../../shared/android-display/model';
import { ANDROID_DISPLAY, androidClient, type AndroidClient, type AndroidDevice, type DisplayRequest,
  type HostState, type Session } from '../../../../../shared/android-display/protocol';
import { BrowserDriver } from '../../../../../shared/android-display/windows/browser';
import { WorkspaceHub } from '../../../../../shared/android-display/windows/hub';
import { ToolFeed } from '../../remoteChat/toolFeed.fixture';

const phone: AndroidDevice = { serial: 'one', name: 'USB', wifi: false, status: 'online' };
const other: AndroidDevice = { ...phone, serial: 'two' };
const a: Session = {
  id: 'first', serial: phone.serial, displayId: 1, connected: false,
  app: { name: 'Clock', package: 'test.clock', version: '1', icon: '', audio: false },
  config: { ...oriented(DEFAULT_CONFIG, true), dpi: 260, computerInput: true, fit: true },
};
const b = { ...a, id: 'second', config: DEFAULT_CONFIG, app: { ...a.app, name: 'Maps', package: 'test.map' } };
const c = { ...a, id: 'another', serial: other.serial };
const online = (tab: Session) => ({ ...tab, connected: true });
const recovered = (tab: Session) => ({ ...online(tab), deviceReconnected: undefined, id: tab.id + '-restored' });
const advance = (ms = 1) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

async function setup(restart: (tab: Session) => Promise<Session> = async tab => recovered(tab)) {
  const feed = new ToolFeed();
  const commands: DisplayRequest[] = [];
  let host: HostState = { devices: [], sessions: [] };
  const call = async (input: DisplayRequest) => {
    if (input.action === 'state') return host;
    commands.push(input);
    if (input.action === 'close') return;
    if (input.action !== 'restart') throw new Error('Unexpected operation');
    const current = host.sessions.find(tab => tab.id === input.id);
    if (!current) throw new Error('client.androidDisplay.closed');
    const next = await restart(current);
    host = { ...host, sessions: host.sessions.map(tab => tab.id === input.id ? next : tab) };
    return next;
  };
  const source = androidClient(call as AndroidClient['call'], undefined, feed.watch);
  const hub = new WorkspaceHub('test', source, new BrowserDriver('/', vi.fn()));
  const push = async (sessions: Session[], status: AndroidDevice['status'] = 'online', deviceError?: string) => {
    host = { sessions, devices: [{ ...phone, status }, other], deviceError };
    feed.push(ANDROID_DISPLAY, host);
    await advance(10);
  };
  hub.start(vi.fn());
  hub.visible(true);
  await advance();
  return { commands, hub, push, view: () => hub.snapshot().layout.windows[0] };
}

it('restarts all lost displays on the returning phone once, preserving order, config and newer selection', async () => {
  let release!: () => void;
  const { hub, view, push, commands } = await setup(async tab => {
    if (tab.id === a.id) await new Promise<void>(resolve => { release = resolve; });
    return recovered(tab);
  });
  try {
    await push([online(a), online(b), c]);
    await push([a, b, c], 'offline');
    await push([a, b, c], 'unauthorized');
    await advance(60_000);
    expect(commands).toEqual([]);
    await push([a, b, c]);
    await push([a, b, c]);
    expect(commands).toEqual([{ action: 'restart', id: a.id, config: a.config }]);
    expect(hub.snapshot().reconnecting).toBe(a.id);
    await hub.act({ kind: 'select', id: b.id });
    release();
    await advance(20);
    expect(commands).toEqual([a, b].map(({ id, config }) => ({ action: 'restart', id, config })));
    expect(view().tabs).toEqual([recovered(a).id, recovered(b).id, c.id]);
    expect(view().selected).toBe(recovered(b).id);
    expect(hub.snapshot().reconnecting).toBeUndefined();
    expect(hub.snapshot().host.sessions).toEqual([recovered(a), recovered(b), c]);
  } finally { hub.visible(false); }
});

it('ignores a healthy stream, an ordinary encoder failure, a discovery error and a closed tab', async () => {
  const { hub, push, commands } = await setup();
  try {
    await push([a, online(b)]);
    await push([a, b], 'offline', 'client.androidDisplay.adbFailed');
    await push([a, online(b)]);
    expect(commands).toHaveLength(0);
    await push([a, b], 'offline');
    await hub.client.call({ action: 'close', id: a.id });
    await push([online(b)]);
    await advance(60_000);
    expect(commands).toEqual([{ action: 'close', id: a.id }]);
  } finally { hub.visible(false); }
});

it('uses the host transport change when a brief unplug was missed between updates', async () => {
  const { hub, push, commands } = await setup();
  try {
    await push([{ ...a, deviceReconnected: true }, b, c]);
    expect(commands).toEqual([{ action: 'restart', id: a.id, config: a.config }]);
    expect(hub.snapshot().host.sessions).toEqual([recovered(a), b, c]);
  } finally { hub.visible(false); }
});

it.each(['missing', 'unavailable'])('checks open sessions if state subscriptions are %s', async mode => {
  const feed = new ToolFeed();
  const offline = { ...phone, status: 'offline' as const };
  const read = vi.fn().mockResolvedValueOnce({ sessions: [a], devices: [offline] })
    .mockResolvedValue({ sessions: [a], devices: [phone] });
  const restart = vi.fn().mockResolvedValue(recovered(a));
  const call = (input: DisplayRequest) => input.action === 'state' ? read() : restart(input);
  const source = androidClient(call as AndroidClient['call'], undefined, mode === 'missing' ? undefined : feed.watch);
  const hub = new WorkspaceHub('compat', source, new BrowserDriver('/', vi.fn()));
  hub.start(vi.fn());
  hub.visible(true);
  await advance();
  feed.watches.forEach(watch => watch.unavailable());
  await advance();
  try {
    expect(read).toHaveBeenCalledTimes(1);
    expect(restart).not.toHaveBeenCalled();
    await advance(5_010);
    expect(read).toHaveBeenCalledTimes(2);
    expect(restart).toHaveBeenCalledExactlyOnceWith({ action: 'restart', id: a.id, config: a.config });
    expect(hub.snapshot().host.sessions).toEqual([recovered(a)]);
    if (mode === 'unavailable') {
      feed.push(ANDROID_DISPLAY, { sessions: [recovered(a)], devices: [phone] });
      await advance(15_000);
      expect(read).toHaveBeenCalledTimes(2);
    }
  } finally { hub.visible(false); }
  await advance(15_000);
  expect(read).toHaveBeenCalledTimes(2);
});

it('continues with other tabs after a failure, bounds retries and pauses when hidden', async () => {
  const { hub, push, commands } = await setup(async tab => {
    if (tab.id === a.id) throw new Error('client.androidDisplay.startFailed');
    return recovered(tab);
  });
  try {
    await push([a, b], 'offline');
    await push([a, b]);
    expect(commands).toHaveLength(2);
    expect(hub.snapshot().host.sessions).toEqual([a, recovered(b)]);
    hub.visible(false);
    await advance(60_000);
    expect(commands).toHaveLength(2);
    hub.visible(true);
    await advance();
    await push([a, recovered(b)]);
    await advance(60_000);
    await push([a, recovered(b)]);
    expect(commands).toHaveLength(4);
    expect(hub.snapshot().host.sessions[0]).toEqual(a);
    await push([a, recovered(b)], 'offline');
    await push([a, recovered(b)]);
    expect(commands).toHaveLength(5);
  } finally { hub.visible(false); }
});

it('honors a close issued while the host is replacing the disconnected session', async () => {
  let release!: () => void;
  const { hub, push, view, commands } = await setup(async tab => {
    await new Promise<void>(resolve => { release = resolve; });
    return recovered(tab);
  });
  try {
    await push([a], 'offline');
    await push([a]);
    const close = hub.client.call({ action: 'close', id: a.id });
    release();
    await close;
    expect(commands.at(-1)).toEqual({ action: 'close', id: recovered(a).id });
    expect(view().tabs).toEqual([]);
    expect(hub.snapshot().host.sessions).toEqual([]);
  } finally { hub.visible(false); }
});

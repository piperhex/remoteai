// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG } from '../../../../../shared/android-display/model';
import { androidClient, type AndroidClient, type DisplayRequest, type Session }
  from '../../../../../shared/android-display/protocol';
import { BrowserDriver } from '../../../../../shared/android-display/windows/browser';
import { Gateway } from '../../../../../shared/android-display/windows/gateway';
import { WorkspaceHub } from '../../../../../shared/android-display/windows/hub';
import { appKey, catalog, placements, remember } from '../../../../../shared/android-display/windows/order';
import { MAIN, NEW, owner, type Action, type Dock, type Layout, type Motion }
  from '../../../../../shared/android-display/windows/types';

const sessions: Session[] = ['a', 'b', 'c'].map((id, index) => ({
  id, serial: index === 2 ? 'phone-2' : 'phone-1', displayId: index + 5, connected: true, config: DEFAULT_CONFIG,
  app: { name: id, package: id === 'c' ? 'a' : id, audio: false, icon: '', version: '1' },
}));
const move = (id = 'a', target = NEW): Action => ({ kind: 'move', id, target, all: false });

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

async function desktop() {
  const popups: (Pick<Window, 'close' | 'focus' | 'moveTo'> & { closed: boolean })[] = [];
  const open = vi.spyOn(window, 'open').mockImplementation(() => {
    const popup = { close: vi.fn(), focus: vi.fn(), moveTo: vi.fn(), resizeTo: vi.fn(),
      closed: false, screenX: 0, screenY: 0,
      outerWidth: 600, innerWidth: 600, outerHeight: 400, innerHeight: 400 };
    popups.push(popup);
    return popup as unknown as Window;
  });
  const driver = new BrowserDriver('/', vi.fn());
  const sync = (items: Session[]) => driver.run(MAIN, { kind: 'sync', catalog: catalog('devices', items) }, []);
  let layout = await sync(sessions);
  const run = async (actor: string, action: Action, docks: Dock[] = []) => {
    layout = await driver.run(actor, action, docks);
  };
  const current = () => layout;
  return { open, popups, current, run, sync };
}

function strip(window: string, top: number): Dock {
  return { window, left: 0, top, width: 300, height: 40, scale: 1, centers: [50], screenX: 0, screenY: 0 };
}

function drag(token: string, y: number, drop = false): Motion {
  return { kind: 'drag', token, id: 'a', point: { x: 40, y, scale: 1, mouse: true }, drop };
}

it('follows the pointer in one provisional popup and waits for a frame before changing owners', async () => {
  const { run, current, open, popups } = await desktop();
  const areas = [strip(MAIN, 0)];
  await run(MAIN, drag('free', 150), areas);
  const floating = current().drag!.floating!;
  expect(floating).toBeTruthy();
  expect(floating).not.toBe(MAIN);
  expect(current().pending).toBeNull();
  expect(owner(current(), 'a')?.id).toBe(MAIN);
  await run(MAIN, drag('free', 200), areas);
  expect(popups[0].moveTo).toHaveBeenLastCalledWith(32, 194);
  await run(MAIN, drag('free', 210, true), areas);
  expect(open).toHaveBeenCalledOnce();
  expect(current().pending?.target).toBe(floating);
  expect(owner(current(), 'a')?.id).toBe(MAIN);
  await run(floating, { kind: 'frame', token: current().pending!.token, binding: 'ready' });
  expect(owner(current(), 'a')?.id).toBe(floating);

  const docks = [...areas, strip(floating, 200)];
  await run(floating, drag('reuse', 300), docks);
  expect(current().drag?.floating).toBe(floating);
  expect(popups[0].moveTo).toHaveBeenLastCalledWith(32, 294);
  await run(floating, { kind: 'cancel', token: 'reuse' });
  expect(popups[0].moveTo).toHaveBeenLastCalledWith(0, 0);
  await run(floating, drag('quick', 320, true), docks);
  expect(popups[0].moveTo).toHaveBeenLastCalledWith(32, 314);
  expect(open).toHaveBeenCalledOnce();
  expect(popups[0].close).not.toHaveBeenCalled();
  expect(current().pending).toBeNull();
  expect(owner(current(), 'a')?.id).toBe(floating);
});

it('keeps the single-tab source behind the receiving window until a frame or rollback', async () => {
  vi.spyOn(window, 'focus').mockImplementation(() => undefined);
  const { run, current, popups } = await desktop();
  await run(MAIN, move());
  const plan = current().pending!;
  await run(plan.target, { kind: 'frame', token: plan.token, binding: 'first' });
  const guest = popups[0];
  const docks = [strip(MAIN, 0), strip(plan.target, 200)];
  for (const token of ['rollback', 'commit']) {
    await run(plan.target, drag(token, 300), docks);
    await run(plan.target, drag(token, 10), docks);
    const moves = vi.mocked(guest.moveTo).mock.calls.length;
    vi.mocked(guest.focus).mockClear();
    await run(plan.target, drag(token, 10, true), docks);
    expect(current().pending?.target).toBe(MAIN);
    expect(guest.moveTo).toHaveBeenCalledTimes(moves);
    expect(guest.focus).not.toHaveBeenCalled();
    const pending = current().pending!.token;
    if (token === 'rollback') {
      await run(MAIN, { kind: 'cancel', token: pending });
      expect(guest.moveTo).toHaveBeenCalledTimes(moves + 1);
      expect(guest.focus).toHaveBeenCalledOnce();
      expect(guest.close).not.toHaveBeenCalled();
    } else {
      await run(MAIN, { kind: 'frame', token: pending, binding: 'second' });
      expect(guest.focus).not.toHaveBeenCalled();
      expect(guest.close).toHaveBeenCalledOnce();
    }
  }
});

it('cancels a closed provisional popup without opening a replacement on release', async () => {
  const { run, current, sync, popups, open } = await desktop();
  const initial = current();
  const areas = [strip(MAIN, 0)];
  await run(MAIN, drag('free', 150), areas);
  popups[0].closed = true;
  await expect(run(MAIN, drag('free', 160, true), areas)).rejects.toThrow('moveFailed');
  expect(await sync(sessions)).toEqual(initial);
  expect(open).toHaveBeenCalledOnce();
});

it('returns to the original window on Escape from the provisional popup without rebinding input', async () => {
  const focus = vi.spyOn(window, 'focus').mockImplementation(() => undefined);
  const { run, current, popups } = await desktop();
  const { gateway, calls } = access(current);
  const main = gateway.forWindow(MAIN);
  const { binding } = await main.call({ action: 'attach', id: 'a', audio: false });
  await run(MAIN, drag('escape', 130), [strip(MAIN, 0)]);
  const popup = current().drag!.floating!;
  await run(popup, { kind: 'cancel', token: 'escape' });
  expect(focus).toHaveBeenCalledOnce();
  expect(popups[0].close).toHaveBeenCalledOnce();
  gateway.revokeMissing();
  await main.call({ action: 'input', id: 'a', binding, sequence: 1, events: [] });
  expect(calls.map(call => call.action)).toEqual(['attach', 'input']);
});

it('uses the browser layout slot only in the source, and the grabbed edge in a receiving window', async () => {
  const { run, current } = await desktop();
  const local = drag('local', 12, true);
  local.point.slot = 2;
  await run(MAIN, local, [strip(MAIN, 0)]);
  expect(current().windows[0].tabs).toEqual(['b', 'a', 'c']);
  await run(MAIN, move('c'));
  const plan = current().pending!;
  await run(plan.target, { kind: 'frame', token: plan.token, binding: 'new' });
  const areas = [strip(MAIN, 0), strip(plan.target, 200)];
  const motion = drag('cross', 210);
  motion.point = { ...motion.point, x: 70, grab: { x: 40, y: 10 }, slot: 2 };
  await run(MAIN, motion, areas);
  expect(current().drag?.hit).toEqual({ target: plan.target, x: 70, grab: 40, index: 0 });
  await run(MAIN, { ...motion, point: { ...motion.point, x: 110 }, drop: true }, areas);
  expect(current().pending?.index).toBe(1);
});

it('cancels the drag if a host update empties the window under the pointer', async () => {
  const { run, current, sync, popups } = await desktop();
  await run(MAIN, move('c'));
  const plan = current().pending!;
  await run(plan.target, { kind: 'frame', token: plan.token, binding: 'fresh' });
  await run(MAIN, drag('gesture', 210), [strip(MAIN, 0), strip(plan.target, 200)]);
  expect(current().drag?.hit?.target).toBe(plan.target);
  const after = await sync(sessions.slice(0, 2));
  expect(after.drag).toBeNull();
  expect(after.windows).toHaveLength(1);
  expect(after.windows[0].tabs).toEqual(['a', 'b']);
  expect(popups[0].close).toHaveBeenCalledOnce();
});

it('does not tear off when the hovered browser window closes just before pointer-up', async () => {
  const { run, current, popups, open } = await desktop();
  await run(MAIN, move('c'));
  const plan = current().pending!;
  await run(plan.target, { kind: 'frame', token: plan.token, binding: 'fresh' });
  const areas = [strip(MAIN, 0), strip(plan.target, 200)];
  await run(MAIN, drag('hover', 210), areas);
  expect(current().drag?.hit?.target).toBe(plan.target);
  await expect(run(MAIN, drag('hover', 210, true), areas.slice(0, 1))).rejects.toThrow('moveFailed');
  popups[0].closed = true;
  await expect(run(MAIN, drag('hover', 210, true), areas)).rejects.toThrow('moveFailed');
  expect(open).toHaveBeenCalledOnce();
  await run(plan.target, { kind: 'lost' });
  expect(current().drag).toBeNull();
  expect(current().windows[0].tabs).toEqual(['a', 'b', 'c']);
});

it('keeps the tab in its detached source if the target closes while acknowledging a frame', async () => {
  const { run, current, popups } = await desktop();
  const detach = async (id: string) => {
    await run(MAIN, move(id));
    const plan = current().pending!;
    await run(plan.target, { kind: 'frame', token: plan.token, binding: 'initial-' + id });
    return plan.target;
  };
  const source = await detach('a');
  const target = await detach('c');
  await run(source, move('a', target));
  const token = current().pending!.token;
  popups[1].closed = true;
  await expect(run(target, { kind: 'frame', token, binding: 'late' })).rejects.toThrow('moveFailed');
  await run(target, { kind: 'lost' });
  expect(owner(current(), 'a')?.id).toBe(source);
  expect(current().windows[0].tabs).toEqual(['b', 'c']);
  expect(current().pending).toBeNull();
});

it('receives one Android host subscription for all visible windows and retires it while hidden', async () => {
  const stop = vi.fn();
  const call = vi.fn();
  const client = androidClient(call, undefined, (input, receive) => {
    expect(input).toEqual({ operation: 'guiAndroidDisplayV1', request: { action: 'state' } });
    (receive as (value: unknown) => void)({ devices: [], sessions });
    return stop;
  });
  const hub = new WorkspaceHub('devices', client, new BrowserDriver('/', vi.fn()));
  hub.start(vi.fn());
  hub.visible(true);
  try {
    await vi.waitFor(() => expect(hub.snapshot().host.sessions).toHaveLength(3));
    expect(call).not.toHaveBeenCalled();
  } finally { hub.visible(false); }
  expect(stop).toHaveBeenCalledOnce();
});

it('ignores a late release after a cancellation and a subsequent fast drop', async () => {
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  const client = androidClient((async () => ({ devices: [], sessions })) as AndroidClient['call']);
  const hub = new WorkspaceHub('devices', client, new BrowserDriver('/', vi.fn()));
  hub.start(vi.fn());
  hub.visible(true);
  try {
    await vi.waitFor(() => expect(hub.snapshot().host.sessions).toHaveLength(3));
    hub.area(strip(MAIN, 0));
    await hub.act(drag('earlier', 20));
    await hub.act({ kind: 'cancel', token: 'earlier' });
    await hub.act(drag('later', 20, true));
    await hub.act(drag('earlier', 150, true));
    await hub.act(drag('later', 150, true));
    expect(open).not.toHaveBeenCalled();
    expect(hub.snapshot().failure).toBeUndefined();
    expect(hub.snapshot().layout.windows[0].tabs).toEqual(['a', 'b', 'c']);
  } finally { hub.visible(false); }
});

function access(layout: () => Layout) {
  const calls: DisplayRequest[] = [];
  const change = vi.fn(async () => undefined);
  const client = androidClient((async (input: DisplayRequest) => {
    calls.push(input);
    if (input.action === 'attach') return { binding: 'view-' + calls.length };
  }) as AndroidClient['call'], async () => new Uint8Array([1, 2]));
  const gateway = new Gateway({ client: () => client, layout, host: () => ({ sessions, devices: [] }),
    command: async () => undefined, change });
  return { gateway, calls, change };
}

it('prepares a single read-only target, then rejects commands bearing the previous token', async () => {
  const { run, current } = await desktop();
  const { gateway, calls } = access(current);
  const main = gateway.forWindow(MAIN);
  const attach = { action: 'attach', id: 'a', audio: false } as const;
  const prior = await main.call(attach);
  const pointer = { id: 'a', binding: prior.binding, sequence: 1, action: 'input', events: [] } as const;
  const stale = () => main.call({ ...pointer, events: [] });
  await run(MAIN, move());
  gateway.revokeMissing();
  const plan = current().pending!;
  const guest = gateway.forWindow(plan.target);
  await expect(stale()).rejects.toThrow('replaced');
  await expect(main.call(attach)).rejects.toThrow('replaced');
  await expect(main.call({ action: 'close', id: 'a' })).rejects.toThrow('replaced');
  const { binding } = await guest.call(attach);
  expect(await guest.read({ id: 'a', binding, sequence: 1 })).toEqual(new Uint8Array([1, 2]));
  const control = () => guest.call({ ...pointer, binding, events: [] });
  await expect(control()).rejects.toThrow('replaced');
  await run(plan.target, { kind: 'frame', token: plan.token, binding });
  await control();
  await expect(stale()).rejects.toThrow('replaced');
  await expect(guest.call({ action: 'close', id: 'b' })).rejects.toThrow('replaced');
  expect(calls.map(call => call.action)).toEqual(['attach', 'detach', 'attach', 'input']);
});

it('restores a single owner on rollback, loss, blocked popups and a late first frame', async () => {
  const { run, current, popups, open } = await desktop();
  const before = current();
  open.mockReturnValueOnce(null);
  await expect(run(MAIN, move())).rejects.toThrow('popupBlocked');
  expect(current()).toEqual(before);
  await run(MAIN, move());
  const plan = current().pending!;
  await expect(run(MAIN, move())).rejects.toThrow();
  await run(MAIN, { kind: 'cancel', token: plan.token });
  expect(popups[0].close).toHaveBeenCalledOnce();
  expect(current()).toEqual(before);
  await run(MAIN, move());
  const next = current().pending!;
  await expect(run(plan.target, { kind: 'frame', token: plan.token, binding: 'late' })).rejects.toThrow();
  await run(next.target, { kind: 'lost' });
  expect(current()).toEqual(before);
  expect(popups[1].close).toHaveBeenCalledOnce();
});

it('keeps per-device order through page restoration, including interrupted sessions and replacement IDs', async () => {
  const { run, current, sync } = await desktop();
  await run(MAIN, { kind: 'move', id: 'c', target: MAIN, index: 0, all: false });
  remember('devices', current(), sessions);
  expect(catalog('devices', sessions).ids).toEqual(['c', 'a', 'b']);
  expect(catalog('other', sessions).ids).toEqual(['a', 'b', 'c']);
  await run(MAIN, move('c'));
  const child = current().pending!.target;
  await run(child, { kind: 'frame', token: current().pending!.token, binding: 'fresh' });
  const disconnected = sessions.map(tab => tab.id === 'c' ? { ...tab, connected: false } : tab);
  expect(owner(await sync(disconnected), 'c')?.id).toBe(child);
  const next = [...sessions.slice(0, 2), { ...sessions[2], id: 'replacement' }];
  await run(MAIN, { kind: 'sync', catalog: catalog('devices', next, ['c', 'replacement']) });
  expect(owner(current(), 'replacement')?.id).toBe(child);
  expect(current().windows.flatMap(view => view.tabs)).toEqual(['a', 'b', 'replacement']);
});

it('invalidates a transfer on disconnect without closing the interrupted app', async () => {
  const { run, sync, popups } = await desktop();
  await run(MAIN, move());
  const result = await sync(sessions.map(s => ({ ...s, connected: s.id !== 'a' })));
  expect(result.pending).toBeNull();
  expect(popups[0].close).toHaveBeenCalledOnce();
  expect(result.windows[0].tabs).toEqual(['a', 'b', 'c']);
  expect(result.windows[0].selected).toBe('a');
});

it('places new apps in the requesting popup and keeps a batch of replacement IDs there', async () => {
  const { run, current, popups } = await desktop();
  await run(MAIN, move('a'));
  const plan = current().pending!;
  await run(plan.target, { kind: 'frame', token: plan.token, binding: 'fresh' });
  const extra = { ...sessions[0], id: 'extra', app: { ...sessions[0].app, package: 'test.clock' } };
  const opening = new Map([[appKey(extra.serial, extra.app.package), plan.target]]);
  const launched = [...sessions, extra];
  const update = async (old: Session[], next: Session[]) => {
    const data = { ...catalog('devices', next), ...placements(old, next, opening) };
    await run(MAIN, { kind: 'sync', catalog: data });
  };
  await update(sessions, launched);
  await run(plan.target, { kind: 'select', id: extra.id });
  await update(launched, launched);
  expect(current().windows[1].tabs).toEqual(['a', extra.id]);
  const next = launched.map(tab => ({ ...tab, id: tab.id + '-new' }));
  await update(launched, next);
  expect(current().windows[1]).toMatchObject({ tabs: ['a-new', 'extra-new'], selected: 'extra-new' });
  expect(current().windows[0]).toMatchObject({ tabs: ['b-new', 'c-new'], selected: 'b-new' });
  expect(popups[0].close).not.toHaveBeenCalled();
});

it('limits the detached launcher to its selected online phone without granting device management', async () => {
  const { run, current } = await desktop();
  await run(MAIN, move('a'));
  const plan = current().pending!;
  const device = { serial: 'phone-1', name: 'Phone', wifi: false, status: 'online' as const };
  const host = { sessions, devices: [device, { ...device, serial: 'phone-2' }] };
  const launched = { ...sessions[0], id: 'new', app: { ...sessions[0].app, package: 'test.clock' } };
  const call = vi.fn(async (request: DisplayRequest) => request.action === 'open' ? launched : { apps: [], total: 0 });
  const change = vi.fn(async () => undefined);
  const gateway = new Gateway({
    client: () => androidClient(call as AndroidClient['call']), layout: current, host: () => host,
    command: async () => undefined, change,
  });
  const guest = gateway.forWindow(plan.target);
  const apps = { action: 'apps' as const, serial: device.serial, refresh: false, offset: 0 };
  const open = { action: 'open' as const, serial: device.serial, package: launched.app.package,
    config: DEFAULT_CONFIG };
  await expect(guest.call(apps)).rejects.toThrow('moveFailed');
  await run(plan.target, { kind: 'frame', token: plan.token, binding: 'ready' });
  await expect(guest.call({ ...apps, serial: 'phone-2' })).rejects.toThrow('moveFailed');
  await expect(guest.call({ ...open, serial: 'phone-2' })).rejects.toThrow('moveFailed');
  await expect(guest.call({ action: 'disconnect', serial: device.serial })).rejects.toThrow('moveFailed');
  await expect(guest.call({ action: 'uninstall', serial: device.serial, user: 0, package: 'a' }))
    .rejects.toThrow('moveFailed');
  expect(call).not.toHaveBeenCalled();
  await expect(guest.call(apps)).resolves.toEqual({ apps: [], total: 0 });
  await expect(guest.call(open)).resolves.toEqual(launched);
  expect(change).toHaveBeenCalledWith({ kind: 'upsert', tab: launched });
  host.devices = [];
  await expect(guest.call(open)).rejects.toThrow('moveFailed');
  expect(call).toHaveBeenCalledTimes(2);
});

it('remembers the order of same-package tabs across sessions reopened one at a time', async () => {
  const { run, current } = await desktop();
  await run(MAIN, { kind: 'move', id: 'c', target: MAIN, index: 0, all: false });
  remember('devices', current(), sessions);
  const fresh = new BrowserDriver('/', vi.fn());
  const reopened = sessions.map(item => ({ ...item, id: item.id + '-new' }));
  expect(catalog('devices', reopened).selected).toBe('c-new');
  let empty = await fresh.run(MAIN, { kind: 'sync', catalog: catalog('devices', []) }, []);
  expect(empty.windows).toHaveLength(1);
  expect(empty.windows[0].tabs).toEqual([]);
  const active: Session[] = [];
  for (const index of [1, 0, 2]) {
    active.push(reopened[index]);
    empty = await fresh.run(MAIN, { kind: 'sync', catalog: catalog('devices', active) }, []);
    remember('devices', empty, active);
  }
  expect(empty.windows[0].tabs).toEqual(['c-new', 'a-new', 'b-new']);
  expect(empty.windows).toHaveLength(1);
});

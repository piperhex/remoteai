// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG, oriented } from '../../../../../shared/android-display/model';
import { ANDROID_DISPLAY, androidClient, type AndroidClient, type DisplayRequest, type Session }
  from '../../../../../shared/android-display/protocol';
import { ToolFeed } from '../../remoteChat/toolFeed.fixture';
import { useWorkspace, type Workspace } from '../../../../../shared/android-display/useWorkspace';
import { usePlaybackVolume, useSessionVolume } from '../../../../../shared/android-display/useVideo';
import { BrowserDriver } from '../../../../../shared/android-display/windows/browser';
import { NEW } from '../../../../../shared/android-display/windows/types';

const tabs: Session[] = ['a', 'b', 'c'].map((name, index) => ({
  id: 'session-' + name, serial: 'usb', displayId: index + 1, config: DEFAULT_CONFIG, connected: true,
  app: { name, package: 'org.' + name, icon: '', version: '1', audio: false },
}));
const device = { name: 'Test phone', serial: 'usb', status: 'online', wifi: false };
const snapshot = { devices: [device], sessions: [] };

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('VideoDecoder', { isConfigSupported: async () => ({ supported: true }) });
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
});
afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('restores separate volume and mute settings without remounting the detached player', async () => {
  const root = createRoot(document.createElement('div'));
  let sound!: ReturnType<typeof useSessionVolume>;
  function Probe({ account }: { account: string }) {
    sound = useSessionVolume(account);
    return null;
  }
  const show = (account: string) => act(async () => root.render(<Probe account={account} />));
  try {
    await show('first');
    await act(async () => sound.setVolume(.35));
    await act(async () => sound.toggleMute());
    await show('second');
    expect(sound.volume).toBe(.8);
    await act(async () => sound.setVolume(.61));
    await show('first');
    expect(sound.volume).toBe(0);
    await act(async () => sound.toggleMute());
    expect(sound.volume).toBe(.35);
    await show('second');
    expect(sound.volume).toBe(.61);
  } finally { await act(async () => root.unmount()); }
});

it('only plays the foreground tab across windows and preserves the selected volume', async () => {
  const focused = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  const root = createRoot(document.createElement('div'));
  let heard = 0;
  function Probe({ level, multiple }: { level: number; multiple: boolean }) {
    heard = usePlaybackVolume(level, multiple);
    return null;
  }
  const focus = async (value: boolean) => {
    focused.mockReturnValue(value);
    await act(async () => { window.dispatchEvent(new Event(value ? 'focus' : 'blur')); });
  };
  try {
    await act(async () => root.render(<Probe level={.42} multiple />));
    expect(heard).toBe(.42);
    await focus(false);
    expect(heard).toBe(0);
    await focus(true);
    expect(heard).toBe(.42);
    await act(async () => root.render(<Probe level={0} multiple />));
    await focus(false);
    await focus(true);
    expect(heard).toBe(0);
    await focus(false);
    await act(async () => root.render(<Probe level={.42} multiple={false} />));
    expect(heard).toBe(.42);
  } finally { await act(async () => root.unmount()); }
});

async function mount(call: (req: DisplayRequest) => Promise<unknown>, scope = 'testing', feed?: ToolFeed) {
  const client = androidClient(call as AndroidClient['call'], undefined, feed?.watch);
  let workspace!: Workspace;
  function Probe() {
    workspace = useWorkspace(scope, client);
    return null;
  }
  const root = createRoot(document.createElement('div'));
  await act(async () => root.render(<Probe />));
  return { current: () => workspace, close: () => act(async () => root.unmount()) };
}

it('remembers the last accepted orientation per account, phone and app and resizes the live tab', async () => {
  const [tab, other] = tabs;
  const commands: DisplayRequest[] = [];
  const wide = oriented(DEFAULT_CONFIG, true);
  const respond = async (request: DisplayRequest) => {
    if (request.action === 'state') return snapshot;
    if (request.action === 'apps') return { apps: [], total: 0 };
    commands.push(request);
    if (request.action === 'open') return { ...tab, config: request.config };
    if (request.action === 'resize') return { ...tab, config: DEFAULT_CONFIG };
    throw new Error('unexpected command');
  };
  const launch = await mount(respond);
  try {
    await act(async () => launch.current().open(tab, { ...wide, width: 960, height: 540 }));
    expect(launch.current().configFor(launch.current().target(tab.app))).toMatchObject({ width: 960, height: 540 });
    expect(launch.current().configFor(other)).toEqual(DEFAULT_CONFIG);
    expect(launch.current().configFor({ ...tab, serial: 'other' })).toEqual(DEFAULT_CONFIG);
  } finally { await launch.close(); }
  const separate = await mount(respond, 'another-account');
  try { expect(separate.current().configFor(tab)).toEqual(DEFAULT_CONFIG); }
  finally { await separate.close(); }
  const view = await mount(respond);
  try {
    await act(async () => view.current().open(tab));
    expect(commands.at(-1)).toMatchObject({ action: 'open', config: wide });
    await act(async () => view.current().open(view.current().target(tab.app), DEFAULT_CONFIG));
    expect(commands.at(-1)).toEqual({ action: 'resize', id: tab.id, width: 720, height: 1280, fit: false });
    expect(view.current().configFor(tab)).toEqual(DEFAULT_CONFIG);
  } finally { await view.close(); }
});

it('restarts only on an accepted keyboard change and never sends that preference to an older host', async () => {
  const app = { ...tabs[0].app, supportsComputerInput: true };
  const target = { app, serial: 'usb' };
  const config = { ...DEFAULT_CONFIG, computerInput: true };
  const requests: DisplayRequest[] = [];
  let reject = false;
  const respond = async (request: DisplayRequest) => {
    if (request.action === 'state') return snapshot;
    if (request.action === 'apps') return { apps: [app], total: 1 };
    requests.push(request);
    if (reject) throw new Error('client.androidDisplay.startFailed');
    if (request.action === 'open' || request.action === 'restart') return { ...tabs[0], app, config: request.config };
    throw new Error('unexpected command');
  };
  const view = await mount(respond);
  try {
    expect(view.current().configFor(target)).toEqual(DEFAULT_CONFIG);
    await act(async () => view.current().open(target));
    await act(async () => view.current().open(view.current().target(app), config));
    expect(requests.at(-1)).toMatchObject({ action: 'restart', config });
    expect(view.current().configFor(target)).toEqual(config);
    expect(view.current().configFor(tabs[0])).toEqual(DEFAULT_CONFIG);
    expect(view.current().configFor({ ...target, serial: 'other' })).toEqual(DEFAULT_CONFIG);
    expect(view.current().configFor({ ...target, app: { ...app, package: 'other.app' } })).toEqual(DEFAULT_CONFIG);
    reject = true;
    await act(async () => view.current().open(view.current().target(app), DEFAULT_CONFIG));
    expect(view.current().configFor(target)).toEqual(config);
  } finally { await view.close(); }
  const separate = await mount(respond, 'another-account');
  try { expect(separate.current().configFor(target)).toEqual(DEFAULT_CONFIG); }
  finally { await separate.close(); }
  reject = false;
  const restored = await mount(respond);
  try {
    await act(async () => restored.current().open(target));
    expect(requests.at(-1)).toMatchObject({ action: 'open', config });
    await act(async () => restored.current().open(restored.current().target(app), DEFAULT_CONFIG));
    expect(requests.at(-1)).toMatchObject({ action: 'restart', config: DEFAULT_CONFIG });
    expect(restored.current().configFor(target)).toEqual(DEFAULT_CONFIG);
  } finally { await restored.close(); }
});

it('does not remember a rejected landscape request', async () => {
  const view = await mount(async request => {
    if (request.action === 'state') return snapshot;
    if (request.action === 'apps') return { apps: [], total: 0 };
    throw new Error('client.androidDisplay.startFailed');
  });
  try {
    await act(async () => view.current().open(tabs[0], oriented(DEFAULT_CONFIG, true)));
    expect(view.current().error).toBe('startFailed');
    expect(view.current().configFor(tabs[0])).toEqual(DEFAULT_CONFIG);
  } finally { await view.close(); }
});

it('keeps the requested orientation when an earlier automatic resize takes longer', async () => {
  const config = { ...DEFAULT_CONFIG, fit: true };
  const tab = { ...tabs[0], config };
  const requests: DisplayRequest[] = [];
  let finish!: () => void;
  const view = await mount(async request => {
    if (request.action === 'state') return { ...snapshot, sessions: [tab] };
    if (request.action === 'apps') return { apps: [], total: 0 };
    if (request.action !== 'resize') throw new Error('unexpected command');
    requests.push(request);
    if (requests.length === 1) await new Promise<void>(resolve => { finish = resolve; });
    const { width, height } = request;
    return { ...tab, config: { ...config, width, height } };
  });
  try {
    const small = { width: 360, height: 640 };
    const wide = oriented(config, true);
    await act(async () => {
      void view.current().resizeToFit(tab.id, small);
      view.current().open(view.current().target(tab.app), wide);
    });
    expect(requests).toHaveLength(1);
    await act(async () => {
      finish();
      await view.current().resizeToFit(tab.id, small);
    });
    expect(requests).toHaveLength(2);
    expect(view.current().active).toEqual({ ...tab, config: wide });
  } finally { await view.close(); }
});

it('keeps one local coordinator through a sign-in during tear-off and isolates account preferences', async () => {
  const root = createRoot(document.createElement('div'));
  const close = vi.fn();
  vi.spyOn(window, 'open').mockReturnValue({ focus: vi.fn(), closed: false, close } as unknown as Window);
  const driver = vi.fn(() => new BrowserDriver('/', vi.fn()));
  const windows = { group: 'local', driver };
  const client = androidClient((async request => request.action === 'state'
    ? { ...snapshot, sessions: tabs } : { apps: [], total: 0 }) as AndroidClient['call']);
  let current!: Workspace;
  function Probe({ scope }: { scope: string }) {
    current = useWorkspace(scope, client, windows);
    return null;
  }
  const show = (scope: string) => act(async () => root.render(<Probe key={scope} scope={scope} />));
  await show('signed-out');
  const port = current.port!;
  const tab = tabs[0];
  try {
    await act(async () => current.prefs.favorite(tab.app.package));
    expect(current.prefs.favorites).toContain(tab.app.package);
    await act(async () => port.act({ kind: 'move', target: NEW, id: tab.id, all: false }));
    const moving = current.layout.pending!;
    expect(moving.active).toBe(tab.id);
    await show('signed-in');
    expect(driver).toHaveBeenCalledOnce();
    expect(current.port).toBe(port);
    expect(current.port?.scope).toBe('signed-in');
    expect(current.layout.pending).toEqual(moving);
    expect(current.prefs.favorites).toEqual([]);
    await act(async () => port.act({ kind: 'cancel', token: moving.token }));
    expect(current.layout.windows).toHaveLength(1);
    expect(current.tabs).toEqual(tabs);
    expect(close).toHaveBeenCalledOnce();
  } finally {
    const plan = port.snapshot().layout.pending;
    if (plan) await act(async () => port.act({ kind: 'cancel', token: plan.token }));
    await act(async () => root.unmount());
  }
});

it('opens both apps on consecutive clicks while preserving a later selection during a slow launch', async () => {
  const launched: string[] = [];
  let complete!: () => void;
  const view = await mount(async request => {
    if (request.action === 'state') return snapshot;
    if (request.action === 'apps') return { apps: tabs.map(tab => tab.app), total: 3 };
    if (request.action !== 'open') throw new Error('unexpected command');
    launched.push(request.package);
    if (launched.length !== 2) await new Promise<void>(resolve => { complete = resolve; });
    return tabs.find(tab => tab.app.package === request.package);
  });
  try {
    const click = (tab: Session) => view.current().open(view.current().target(tab.app));
    await act(async () => { click(tabs[0]); click(tabs[1]); });
    expect(launched).toEqual(['org.a']);
    await act(async () => complete());
    expect(launched).toEqual(['org.a', 'org.b']);
    expect(view.current().tabs).toEqual(tabs.slice(0, 2));
    expect(view.current().active?.id).toBe(tabs[1].id);
    await act(async () => click(tabs[2]));
    await act(async () => click(tabs[0]));
    await act(async () => complete());
    expect(view.current().active?.id).toBe(tabs[0].id);
    expect(view.current().tabs).toEqual(tabs);
    expect(launched).toEqual(['org.a', 'org.b', 'org.c']);
  } finally { await view.close(); }
});

it('keeps a disconnected tab available for restart without counting it as running', async () => {
  const interrupted = { ...tabs[0], connected: false };
  const otherPhone = { ...tabs[2], serial: 'other' };
  const state = { ...snapshot, sessions: [interrupted, tabs[1], otherPhone] };
  const view = await mount(async request => request.action === 'state' ? state : { apps: [], total: 0 });
  try {
    expect(view.current().tabs).toHaveLength(3);
    expect(view.current().active).toEqual(interrupted);
    expect(view.current().target(interrupted.app).session).toEqual(interrupted);
    expect(view.current().running).toEqual([tabs[1]]);
    state.sessions = [tabs[0], tabs[1], otherPhone];
    await act(async () => view.current().refresh());
    expect(view.current().running).toEqual(tabs.slice(0, 2));
    expect(view.current().active?.id).toBe(interrupted.id);
  } finally { await view.close(); }
});

it('only restarts an interrupted display on an explicit request and keeps the other tab alive', async () => {
  const interrupted = { ...tabs[0], connected: false };
  const restored = { ...tabs[0], id: 'restored', displayId: 4 };
  const state = { ...snapshot, sessions: [tabs[1], interrupted] };
  const calls: DisplayRequest[] = [];
  const view = await mount(async request => {
    if (request.action === 'state') return state;
    if (request.action === 'apps') return { apps: [], total: 0 };
    calls.push(request);
    return restored;
  });
  try {
    const selected = view.current().target(interrupted.app);
    await act(async () => view.current().open(selected));
    expect(view.current().active).toEqual(interrupted);
    expect(calls).toEqual([]);
    await act(async () => view.current().open(selected, DEFAULT_CONFIG));
    expect(calls).toEqual([{ action: 'restart', id: interrupted.id, config: DEFAULT_CONFIG }]);
    expect(view.current().running).toEqual([tabs[1], restored]);
    expect(view.current().active).toEqual(restored);
    expect(view.current().target(interrupted.app, 'other').session).toBeUndefined();
  } finally { await view.close(); }
});

it('waits for manual refresh after an app catalog error and drops the removed package preferences', async () => {
  vi.useFakeTimers();
  let fail = false;
  const reads = vi.fn(async (refresh: boolean) => {
    if (refresh && fail) throw new Error('client.androidDisplay.adbFailed');
    return { apps: tabs.map(tab => tab.app), total: tabs.length, packageUser: 0 };
  });
  const view = await mount(async request => {
    if (request.action === 'state') return snapshot;
    if (request.action === 'apps') return reads(request.refresh);
    throw new Error('Unexpected side effect');
  });
  const id = tabs[0].app.package;
  try {
    expect(view.current().catalog.user).toBe(0);
    await act(async () => {
      view.current().prefs.favorite(id);
      view.current().prefs.used(id);
      view.current().prefs.favorite(tabs[1].app.package);
    });
    fail = true;
    await act(async () => {
      view.current().prefs.remove(id);
      view.current().catalog.remove(id);
      view.current().refresh();
    });
    expect(view.current().prefs.favorites).toEqual([tabs[1].app.package]);
    expect(view.current().prefs.recent).toEqual([]);
    expect(view.current().catalog.apps.map(item => item.package)).not.toContain(id);
    expect(view.current().catalog.loading).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(reads.mock.calls).toEqual([[false], [true]]);
    expect(view.current().catalog.error).toBe('adbFailed');
    fail = false;
    await act(async () => view.current().refresh());
    expect(reads.mock.calls).toEqual([[false], [true], [true]]);
    expect(view.current().catalog.apps).toHaveLength(3);
    expect(view.current().catalog.error).toBeUndefined();
  } finally { await view.close(); }
});

it('keeps the chosen phone in the launcher when another phone gets a replacement session ID', async () => {
  const feed = new ToolFeed();
  const selected = { ...device, serial: 'another' };
  const call = vi.fn(async () => ({ apps: [], total: 0 }));
  const view = await mount(call, 'phones', feed);
  const update = (sessions: Session[]) => act(async () => {
    feed.push(ANDROID_DISPLAY, { devices: [device, selected], sessions });
  });
  try {
    await update([tabs[0]]);
    await act(async () => view.current().choose(selected.serial));
    await update([{ ...tabs[0], id: 'restored' }]);
    expect(view.current().tabs[0].id).toBe('restored');
    expect(view.current().device?.serial).toBe(selected.serial);
    expect(view.current().active).toBeUndefined();
    expect(view.current().target(tabs[0].app)).toMatchObject({ serial: selected.serial, session: undefined });
    await act(async () => view.current().select(view.current().tabs[0]));
    expect(view.current().device?.serial).toBe(device.serial);
  } finally { await view.close(); }
});

it('follows ADB setup only while visible and resumes normal discovery after it finishes', async () => {
  vi.useFakeTimers();
  const missing = { devices: [], sessions: [], deviceError: 'client.androidDisplay.adbMissing' };
  const list = vi.fn().mockResolvedValue(snapshot);
  const feed = new ToolFeed();
  const view = await mount(async req => req.action === 'state' ? list() : { apps: [], total: 0 }, 'testing', feed);
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const hidden = (value: boolean) => act(async () => {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(value);
    document.dispatchEvent(new Event('visibilitychange'));
  });
  try {
    await act(async () => feed.push(ANDROID_DISPLAY, { ...missing, adbInstall: 'downloading' }));
    await advance(1_000);
    expect(view.current().adbInstall).toBe('downloading');
    await act(async () => feed.push(ANDROID_DISPLAY, { ...missing, adbInstall: 'installing' }));
    expect(view.current().adbInstall).toBe('installing');
    await hidden(true);
    await advance(10_000);
    expect(feed.watches.size).toBe(0);
    await hidden(false);
    expect(feed.watches.size).toBe(1);
    await act(async () => feed.push(ANDROID_DISPLAY, snapshot));
    expect(view.current().adbInstall).toBeUndefined();
    expect(view.current().error).toBeUndefined();
    expect(view.current().serial).toBe('usb');
    await advance(60_000);
    expect(list).not.toHaveBeenCalled();
  } finally { await view.close(); }
  await advance(10_000);
  expect(feed.watches.size).toBe(0);
  expect(list).not.toHaveBeenCalled();
});

it('keeps compatibility reads single-flight and stops while hidden or unmounted', async () => {
  vi.useFakeTimers();
  let release!: () => void;
  const list = vi.fn(async () => {
    await new Promise<void>(resolve => { release = resolve; });
    return snapshot;
  });
  const view = await mount(async request => request.action === 'state' ? list() : { apps: [], total: 0 });
  const advance = () => act(async () => { await vi.advanceTimersByTimeAsync(15_100); });
  const hidden = (value: boolean) => act(async () => {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(value);
    document.dispatchEvent(new Event('visibilitychange'));
  });
  try {
    await advance();
    expect(list).toHaveBeenCalledTimes(1);
    await hidden(true);
    await act(async () => release());
    await advance();
    expect(list).toHaveBeenCalledTimes(1);
    await hidden(false);
    expect(list).toHaveBeenCalledTimes(2);
    await act(async () => release());
    expect(view.current().serial).toBe('usb');
  } finally { await view.close(); }
  await advance();
  expect(list).toHaveBeenCalledTimes(2);
});

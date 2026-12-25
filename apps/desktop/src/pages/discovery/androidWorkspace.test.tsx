// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG } from '../../../../../shared/android-display/model';
import { androidClient, type AndroidClient, type DisplayRequest, type Session }
  from '../../../../../shared/android-display/protocol';
import { useWorkspace, type Workspace } from '../../../../../shared/android-display/useWorkspace';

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

async function mount(call: (req: DisplayRequest) => Promise<unknown>) {
  const client = androidClient(call as AndroidClient['call']);
  let workspace!: Workspace;
  function Probe() {
    workspace = useWorkspace('testing', client);
    return null;
  }
  const root = createRoot(document.createElement('div'));
  await act(async () => root.render(<Probe />));
  return { current: () => workspace, close: () => act(async () => root.unmount()) };
}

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

it('keeps device polling single-flight and stops it while hidden or unmounted', async () => {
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

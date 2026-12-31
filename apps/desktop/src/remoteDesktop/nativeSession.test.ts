import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { NativeDesktopSession } from './nativeSession';
import { watchLocalGuiTool } from '../api/guiToolUpdates';
import { DEFAULT_SETTINGS, validateSettings } from '../../../../shared/remote-desktop/protocol';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
const subscriptions = vi.hoisted(() => {
  const stop = vi.fn();
  const watch = vi.fn((_body: Record<string, unknown>, _receive: (value: unknown) => void, _error: () => void) => stop);
  return { watch, stop };
});
vi.mock('../api/guiToolUpdates', () => ({ watchLocalGuiTool: subscriptions.watch }));
const latest = () => subscriptions.watch.mock.calls.at(-1)!;
const call = vi.mocked(invoke);
it('reports privacy applied by the host before its first video offer without a viewer-side toggle', async () => {
  const original = call.getMockImplementation()!;
  call.mockImplementation(async (command, args) => command === 'remote_desktop_stream_open'
    ? { sdp: 'private-offer', displayState: { privacyScreen: true, displayId: 'private', displays: [] } }
    : original(command, args));
  const session = new NativeDesktopSession(watchLocalGuiTool, DEFAULT_SETTINGS, []);
  await expect(session.open()).resolves.toMatchObject({ sdp: 'private-offer', privacyScreen: true, displayId: 'private' });
  expect(call.mock.calls.some(([command]) => command === 'remote_desktop_privacy')).toBe(false);
  await session.close();
});
it('routes security changes to the active native lease and rejects writes after close', async () => {
  const original = call.getMockImplementation()!;
  const state = { lockOnDisconnect: true, muteHost: false };
  call.mockImplementation(async (command, args) => command === 'remote_desktop_security'
    ? state : original(command, args));
  const session = new NativeDesktopSession(watchLocalGuiTool, DEFAULT_SETTINGS, []);
  await session.open();
  await expect(session.security({ lockOnDisconnect: true })).resolves.toEqual(state);
  expect(call).toHaveBeenCalledWith('remote_desktop_security', {
    id: 'native-lease', change: { lockOnDisconnect: true },
  });
  await session.close();
  await expect(session.security({ muteHost: true })).rejects.toThrow('桌面连接已结束');
});
it.each([false, true])('resizes a privacy=%s desktop and updates capture without replacing the peer', async privacyScreen => {
  const original = call.getMockImplementation()!;
  const resolution = { width: 1920, height: 1080 };
  const display = { id: 'selected', name: 'DISPLAY1', primary: true, ...resolution };
  call.mockImplementation(async (command, args) => command === 'remote_desktop_privacy'
    ? { pending: false, ticket: 'size', snapshot: { privacyScreen, displayId: display.id,
      displays: [display], resolutions: [resolution] } } : original(command, args));
  const session = new NativeDesktopSession(watchLocalGuiTool, DEFAULT_SETTINGS, []);
  await session.open();
  await expect(session.resolution(resolution)).resolves.toMatchObject({ privacyScreen, displays: [display] });
  expect(call).toHaveBeenCalledWith('remote_desktop_privacy', { id: 'native-lease', resolution });
  expect(call).toHaveBeenLastCalledWith('remote_desktop_stream_update', { id: 'native-lease',
    profile: expect.objectContaining({ width: 1920 }) });
  expect(call.mock.calls.filter(([command]) => command === 'remote_desktop_stream_open')).toHaveLength(1);
  expect(session.closed).toBe(false); await session.close();
});
it('does not touch privacy during ordinary sessions and preserves the native lease when toggled', async () => {
  const original = call.getMockImplementation()!;
  call.mockImplementation(async (command, args) => {
    if (command === 'remote_desktop_privacy') {
      return { ticket: 'test', pending: false,
        snapshot: { displayId: 'private', privacyScreen: (args as { enabled: boolean }).enabled, displays: [] } };
    }
    return original(command, args);
  });
  const session = new NativeDesktopSession(watchLocalGuiTool, DEFAULT_SETTINGS, []);
  await session.open(); await session.update(DEFAULT_SETTINGS);
  expect(call.mock.calls.some(([command]) => command === 'remote_desktop_privacy')).toBe(false);
  await expect(session.privacy(true)).resolves.toMatchObject({ privacyScreen: true });
  await expect(session.privacy(false)).resolves.toMatchObject({ privacyScreen: false });
  expect(call.mock.calls.filter(([command]) => command === 'remote_desktop_stream_open')).toHaveLength(1);
  expect(call.mock.calls.some(([command]) => command === 'remote_desktop_stream_close')).toBe(false);
  await session.close();
});

it('subscribes to a pending privacy transition without querying its ticket', async () => {
  const original = call.getMockImplementation()!;
  call.mockImplementation(async (command, args) => {
    if (command !== 'remote_desktop_privacy') return original(command, args);
    return { ticket: 'test', pending: true };
  });
  const session = new NativeDesktopSession(watchLocalGuiTool, DEFAULT_SETTINGS, []);
  await session.open();
  const changing = session.privacy(true);
  await vi.advanceTimersByTimeAsync(250);
  expect(latest()[0]).toEqual({ operation: 'remoteDesktopPrivacy', id: 'native-lease', ticket: 'test' });
  latest()[1]({ ticket: 'test', pending: false, snapshot: { privacyScreen: true, displayId: 'private', displays: [] } });
  await expect(changing).resolves.toMatchObject({ privacyScreen: true });
  expect(call.mock.calls.filter(([command]) => command === 'remote_desktop_privacy')).toHaveLength(1);
  expect(session.closed).toBe(false);
  await session.close();
});

it.each([
  'client.remoteDesktop.privacyRequiresUnattended',
  '请先在电脑的远程设置中开启无人值守，再使用隐私屏。',
  '请在电脑上确认安装，完成后再点一次隐私屏。',
  '请先解锁电脑，再点隐私屏确认安装。',
])('preserves capture on preflight refusal (%s) but closes an ambiguous accepted toggle', async message => {
  const original = call.getMockImplementation()!;
  let accepted = false;
  call.mockImplementation(async (command, args) => {
    if (command !== 'remote_desktop_privacy') return original(command, args);
    if (!accepted) throw message;
    return { ticket: 'test', pending: true };
  });
  const session = new NativeDesktopSession(watchLocalGuiTool, DEFAULT_SETTINGS, []);
  await session.open();
  await expect(session.privacy(true)).rejects.toThrow(message);
  expect(session.closed).toBe(false);
  accepted = true;
  const changing = expect(session.privacy(true)).rejects.toThrow('client.remoteDesktop.privacyFailed');
  await vi.advanceTimersByTimeAsync(250);
  latest()[2]();
  await changing;
  expect(session.closed).toBe(true);
  expect(call).toHaveBeenCalledWith('remote_desktop_stream_close', { id: 'native-lease' });
});
it('starts automatic native capture at maximum quality and restores it after manual settings', async () => {
  const session = new NativeDesktopSession(watchLocalGuiTool, DEFAULT_SETTINGS, []);
  await session.open();
  const automatic = { width: 2560, fps: 60, bitrate: 12_000_000, codec: 'h264',
    adaptiveFps: true, adaptiveResolution: true };
  expect(call).toHaveBeenCalledWith('remote_desktop_stream_open', { request: expect.objectContaining({
    profile: automatic,
  }) });
  await session.update({ quality: 'clear', fps: 45 });
  expect(call).toHaveBeenLastCalledWith('remote_desktop_stream_update', { id: 'native-lease', profile: {
    width: 1920, fps: 45, bitrate: 8_000_000, codec: 'h264', adaptiveFps: false, adaptiveResolution: false,
  } });
  await session.update(DEFAULT_SETTINGS);
  expect(call).toHaveBeenLastCalledWith('remote_desktop_stream_update', { id: 'native-lease', profile: automatic });
  await session.close();
});

it('keeps automatic scaling below the compatibility cap without changing display or saving preferences', async () => {
  const session = new NativeDesktopSession(watchLocalGuiTool, DEFAULT_SETTINGS, []);
  await session.open();
  call.mockClear();
  await session.update(validateSettings({ quality: 'clear', fps: 120, adaptiveResolution: true }));
  expect(call).toHaveBeenCalledExactlyOnceWith('remote_desktop_stream_update', { id: 'native-lease', profile: {
    width: 1920, fps: 120, bitrate: 8_000_000, codec: 'h264', adaptiveFps: false, adaptiveResolution: true,
  } });
  const manual = { quality: 'original', fps: 120 };
  expect(validateSettings({ ...manual, adaptiveResolution: true })).toEqual(manual);
  await session.update(validateSettings(manual));
  expect(call).toHaveBeenLastCalledWith('remote_desktop_stream_update', { id: 'native-lease',
    profile: expect.objectContaining({ width: 2560, adaptiveResolution: false, fps: 120 }) });
  await session.close();
});

it('requests HEVC only for receivers that advertised it', async () => {
  const session = new NativeDesktopSession(watchLocalGuiTool, { ...DEFAULT_SETTINGS, videoCodecs: ['h265', 'h264'] }, []);
  await session.open();
  expect(call).toHaveBeenCalledWith('remote_desktop_stream_open', { request: expect.objectContaining({
    profile: expect.objectContaining({ codec: 'h265' }),
  }) });
  await session.close();
});
beforeEach(() => {
  vi.useFakeTimers(); call.mockReset(); subscriptions.watch.mockClear(); subscriptions.stop.mockClear();
  call.mockImplementation(async command => {
    if (command === 'remote_desktop_stream_available') return true;
    if (command === 'remote_desktop_open') return 'native-lease';
    if (command === 'remote_desktop_stream_open') return { sdp: 'offer' };
    return { closed: false };
  });
});
afterEach(() => { vi.useRealTimers(); });

it.each([
  ['remote_desktop_stream_available', false, 'runtime-check', 'runtime-unavailable'],
  ['remote_desktop_stream_available', 'private native failure', 'runtime-check', 'unknown'],
  ['remote_desktop_open', '请在 Mac 的远程设置中开启屏幕录制权限，然后重新连接。',
    'capture-open', 'screen-permission'],
  ['remote_desktop_open', '未找到可用显示器，请确认电脑已连接显示器并登录桌面。', 'capture-open', 'no-displays'],
  ['remote_desktop_stream_open', '未能启动屏幕共享，请重新打开电脑端应用后重试。', 'stream-open', 'encoder-start'],
])('uploads early native startup failures at %s', async (failingCommand, error, stage, desktopError) => {
  const original = call.getMockImplementation()!, diagnostic = vi.fn();
  call.mockImplementation(async (command, args) => {
    if (command !== failingCommand) return original(command, args);
    if (error === false) return false;
    throw error;
  });
  const session = new NativeDesktopSession(watchLocalGuiTool, DEFAULT_SETTINGS, [], undefined, diagnostic);
  await expect(session.open()).rejects.toBeDefined();
  const failures = diagnostic.mock.calls.filter(([event]) => event === 'desktop-failed');
  expect(failures).toHaveLength(1);
  expect(failures[0][1]).toMatchObject({ stage, desktopError, durationMs: expect.any(Number) });
  if (typeof error === 'string') expect(JSON.stringify(diagnostic.mock.calls)).not.toContain(error);
  if (stage !== 'stream-open') expect(call.mock.calls.some(([command]) => command === 'remote_desktop_stream_open'))
    .toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

it('reports safe platform and display metadata without names, IDs or credentials', async () => {
  const original = call.getMockImplementation()!, diagnostic = vi.fn();
  call.mockImplementation(async (command, args) => {
    if (command === 'remote_desktop_open') return { id: 'private-lease', nativeOnly: true, platform: 'macos',
      displays: [{ id: 'private-id', name: 'private-name' }], permissions: { enabled: true } };
    return original(command, args);
  });
  const session = new NativeDesktopSession(watchLocalGuiTool, DEFAULT_SETTINGS,
    [{ urls: 'turn:private.test', username: 'private-user', credential: 'private-secret' }], undefined, diagnostic);
  await session.open();
  expect(diagnostic).toHaveBeenCalledWith('desktop-stage', expect.objectContaining({
    stage: 'ready', hostPlatform: 'macos', displayCount: 1, nativeOnly: true, desktopEnabled: true,
  }));
  expect(JSON.stringify(diagnostic.mock.calls)).not.toContain('private');
  await session.close();
});

it('renews only the authenticated expiry and closes when renewal is refused', async () => {
  const expiresAt = Date.now() + 30_000;
  const session = new NativeDesktopSession(watchLocalGuiTool, DEFAULT_SETTINGS, [], expiresAt);
  await session.open();
  expect(call).toHaveBeenCalledWith('remote_desktop_open', { displayId: undefined, expiresAt });
  expect(latest()[0]).toEqual({ operation: 'remoteDesktopStatus', id: 'native-lease', expiresAt });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(call.mock.calls.some(([command]) => command === 'remote_desktop_renew')).toBe(false);
  await session.renew(expiresAt + 1000);
  expect(call).toHaveBeenCalledWith('remote_desktop_renew', { id: 'native-lease', expiresAt: expiresAt + 1000 });
  expect(latest()[0].expiresAt).toEqual(expiresAt + 1000);
  latest()[2]();
  expect(session.closed).toBe(true);
  expect(call).toHaveBeenCalledWith('remote_desktop_stream_close', { id: 'native-lease' });
});

it('releases a lease returned after cancellation without starting capture', async () => {
  let resolveLease!: (value: string) => void;
  call.mockImplementation(async command => command === 'remote_desktop_stream_available'
    ? true : command === 'remote_desktop_open' ? new Promise<string>(resolve => { resolveLease = resolve; }) : undefined);
  const diagnostic = vi.fn();
  const session = new NativeDesktopSession(watchLocalGuiTool, DEFAULT_SETTINGS, [], undefined, diagnostic);
  const opening = session.open();
  const rejected = expect(opening).rejects.toThrow('连接已结束');
  await vi.advanceTimersByTimeAsync(0);
  session.close(); resolveLease('late-lease');
  await rejected;
  expect(call).toHaveBeenCalledWith('remote_desktop_stream_close', { id: 'late-lease' });
  expect(call.mock.calls.some(([command]) => command === 'remote_desktop_stream_open')).toBe(false);
  expect(diagnostic).toHaveBeenCalledWith('desktop-stage', expect.objectContaining({ stage: 'cancelled' }));
  expect(diagnostic.mock.calls.some(([event]) => event === 'desktop-failed')).toBe(false);
});

it('waits for failed encoder cleanup before allowing the fallback to open', async () => {
  const original = call.getMockImplementation()!;
  const events: string[] = [];
  call.mockImplementation(async (command, args) => {
    if (command === 'remote_desktop_stream_open') throw new Error('unsupported encoder');
    if (command === 'remote_desktop_stream_close') {
      await new Promise(resolve => setTimeout(resolve, 30)); events.push('closed'); return;
    }
    return original(command, args);
  });
  const session = new NativeDesktopSession(watchLocalGuiTool, DEFAULT_SETTINGS, []);
  const opening = session.open().catch(() => { events.push('fallback'); });
  await vi.advanceTimersByTimeAsync(50); await opening;
  expect(events).toEqual(['closed', 'fallback']);
});

it('reports a native video interval only once per sender update', async () => {
  const diagnostic = vi.fn();
  const original = call.getMockImplementation()!;
  call.mockImplementation(async (command, args) => command === 'remote_desktop_open'
    ? { id: 'native-lease', displays: [{ id: 'private', name: 'private', width: 3840, height: 2160, primary: true }] }
    : original(command, args));
  const session = new NativeDesktopSession(watchLocalGuiTool, DEFAULT_SETTINGS, [], undefined, diagnostic);
  await session.open();
  for (const sample of [2, 2, 3]) {
    latest()[1]({ closed: false, bitrate: 2_520_000, connection: 'relay', videoSender: { sample, sentBps: 2_200_000 } });
  }
  await session.close();
  await vi.advanceTimersByTimeAsync(4000);
  const samples = diagnostic.mock.calls.filter(([event]) => event === 'desktop-video');
  expect(samples.map(([, fields]) => fields.videoSample)).toEqual([2, 3]);
  expect(samples[0][1]).toMatchObject({
    mode: 'relay', targetBps: 2_520_000, sentBps: 2_200_000, sourceWidth: 3840, sourceHeight: 2160,
  });
  expect(JSON.stringify(samples)).not.toContain('private');
});

it('passes authenticated TURN credentials and receives a single stream status subscription', async () => {
  const ice = [{ urls: 'turn:relay.test:3479', username: 'temporary', credential: 'test-only' }];
  const session = new NativeDesktopSession(watchLocalGuiTool, DEFAULT_SETTINGS, ice);
  expect(await session.open()).toEqual({ sdp: 'offer', iceServers: ice });
  expect(call).toHaveBeenCalledWith('remote_desktop_stream_open', { request: expect.objectContaining({
    iceServers: [{ ...ice[0], urls: [ice[0].urls] }],
  }) });
  const notify = latest()[1];
  await vi.advanceTimersByTimeAsync(20_000);
  expect(subscriptions.watch).toHaveBeenCalledOnce();
  expect(call.mock.calls.some(([command]) => command === 'remote_desktop_stream_status')).toBe(false);
  await session.close();
  notify({ closed: false });
  await vi.advanceTimersByTimeAsync(20_000);
  expect(subscriptions.stop).toHaveBeenCalledOnce();
  expect(subscriptions.watch).toHaveBeenCalledOnce();
});

it('opens the selected screen, returns discovery and waits for native close before another screen opens', async () => {
  const original = call.getMockImplementation()!;
  const display = { id: 'second', name: 'DISPLAY2', width: 1080, height: 1920, primary: false };
  let release!: () => void;
  call.mockImplementation(async (command, args) => {
    if (command === 'remote_desktop_open') return { id: 'lease-2', displays: [display], displayId: display.id };
    if (command === 'remote_desktop_stream_close') return new Promise<void>(resolve => { release = resolve; });
    return original(command, args);
  });
  const session = new NativeDesktopSession(watchLocalGuiTool, { ...DEFAULT_SETTINGS, displayId: display.id }, []);
  expect(await session.open()).toMatchObject({ displays: [display], displayId: display.id });
  expect(call).toHaveBeenCalledWith('remote_desktop_open', { displayId: display.id });
  let closed = false;
  const closing = session.close().then(() => { closed = true; });
  await Promise.resolve(); expect(closed).toBe(false);
  const repeatedClose = session.close();
  release(); await closing; await repeatedClose;
  expect(closed).toBe(true);
  expect(call.mock.calls.filter(([command]) => command === 'remote_desktop_stream_close')).toHaveLength(1);
});

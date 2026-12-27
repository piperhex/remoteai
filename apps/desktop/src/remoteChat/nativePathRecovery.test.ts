import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ConnectionAttempts } from '../../../../shared/remote-chat/connectionAttempts';
import { closeNativeMedia, openNativeMedia } from '../../../../shared/remote-desktop/nativeMedia';
import { NativePathRecovery } from '../../../../shared/remote-chat/nativePathRecovery';
import { HotPeer } from '../../../../shared/remote-chat/hotPeer';
import { NativePath, type NativeChannel, type NativePathOptions } from '../../../../shared/remote-chat/nativePath';
import { DEFAULT_CHAT_POLICY, setChatPolicy } from '../../../../shared/remote-chat/policy';

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(100_000); });
afterEach(() => { setChatPolicy(DEFAULT_CHAT_POLICY); vi.useRealTimers(); });

function harness() {
  const options: NativePathOptions = { desktop: true, sessionId: 'session', config: {
    secret: 'secret', servers: [], stunServers: [], expiresAt: 200_000,
  } };
  const channels: NativeChannel[] = [];
  const create = vi.fn((_options: NativePathOptions) => {
    let state = 'connecting';
    const channel: NativeChannel = { get readyState() { return state; }, bufferedAmount: 0,
      renew: vi.fn(), send: vi.fn(), close: vi.fn(() => { state = 'closed'; }),
      onOpen: vi.fn(), onClose: vi.fn(), onMessage: vi.fn() };
    channels.push(channel); return channel;
  });
  return { options, create, channels, attach: vi.fn() };
}

it('restarts a terminated engine with the renewed grant and never duplicates a live attempt', () => {
  const test = harness();
  const recovery = new NativePathRecovery(test.options, test.create, test.attach);
  vi.advanceTimersByTime(30_000); recovery.recover(true);
  expect(test.create).toHaveBeenCalledOnce();
  recovery.renew(300_000); test.channels[0].close(); recovery.recover(true);
  expect(test.create).toHaveBeenCalledTimes(2);
  expect(test.create.mock.calls[1][0].config.expiresAt).toBe(300_000);
  expect(test.options.config.expiresAt).toBe(200_000);
  recovery.recover(true); expect(test.create).toHaveBeenCalledTimes(2);
  recovery.stop(); vi.advanceTimersByTime(20_000); recovery.recover(true);
  expect(test.create).toHaveBeenCalledTimes(2);
});

it('waits for the mobile handle to close before starting another discovery with the renewed lease', async () => {
  const test = harness(), attempts = new ConnectionAttempts();
  let release!: () => void;
  const closed = new Promise<void>(resolve => { release = resolve; });
  const bridge = { open: vi.fn(async () => 'old'), close: vi.fn(() => closed), send: vi.fn() };
  test.create.mockImplementationOnce(options => new NativePath(options, bridge));
  const recovery = new NativePathRecovery(test.options, test.create, test.attach, attempts);
  vi.advanceTimersByTime(50_000);
  recovery.recover(true, true);
  vi.advanceTimersByTime(44_999);
  recovery.recover(true, true);
  expect(bridge.close).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  recovery.recover(true, true);
  await vi.advanceTimersByTimeAsync(1000);
  expect(bridge.close).toHaveBeenCalledExactlyOnceWith('old');
  recovery.renew(300_000);
  recovery.recover(true, true);
  expect(test.create).toHaveBeenCalledOnce();
  release();
  await vi.advanceTimersByTimeAsync(1);
  recovery.recover(true, true);
  expect(test.create).toHaveBeenCalledTimes(2);
  expect(test.create.mock.calls[1][0].config.expiresAt).toBe(300_000);
  expect(attempts.snapshot().map(row => row.kind)).toEqual(['retry', 'timeout', 'connecting']);
  recovery.close();
});

it('only times out continuous failed recovery with signaling and respects live policy changes', () => {
  const { options, create, channels, attach } = harness();
  const recovery = new NativePathRecovery(options, create, attach);
  recovery.renew(400_000);
  recovery.recover(true, true);
  vi.advanceTimersByTime(40_000);
  recovery.recover(true, false);
  vi.advanceTimersByTime(60_000);
  recovery.recover(true, true);
  expect(channels[0].close).not.toHaveBeenCalled();
  vi.advanceTimersByTime(46_000);
  recovery.recover(false, true);
  setChatPolicy({ ...DEFAULT_CHAT_POLICY, p2pNegotiationTimeoutSeconds: 60 });
  recovery.recover(true, true);
  setChatPolicy({ ...DEFAULT_CHAT_POLICY, p2pRetryIntervalSeconds: 60 });
  recovery.recover(true, true);
  expect(channels[0].close).not.toHaveBeenCalled();
  vi.advanceTimersByTime(14_000);
  recovery.recover(true, true);
  expect(channels[0].close).toHaveBeenCalledOnce();
  recovery.stop();
  vi.advanceTimersByTime(30_000);
  recovery.recover(true, true);
  expect(create).toHaveBeenCalledOnce();
});

it('does not let a hung bridge close prevent later retries or revive a stopped engine', () => {
  const { options, create, channels, attach } = harness();
  const recovery = new NativePathRecovery(options, create, attach);
  channels[0].close = () => new Promise<void>(() => {});
  recovery.recover(true, true);
  vi.advanceTimersByTime(45_000);
  recovery.recover(true, true);
  vi.advanceTimersByTime(4999);
  recovery.recover(true, true);
  expect(create).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(1);
  recovery.recover(true, true);
  expect(create).toHaveBeenCalledTimes(2);
  recovery.close();
});

it('protects active desktop media, then permits fresh discovery when the last view closes', async () => {
  const { options, create, channels, attach } = harness();
  const recovery = new NativePathRecovery(options, create, attach);
  recovery.renew(400_000);
  const closeMedia = vi.fn(async () => {});
  channels[0].openMedia = async () => ({
    endpoint: { urls: [], localAddress: 'local', remoteAddress: 'remote' },
    status: async () => ({ direct: true, ipv6: false }), close: closeMedia,
  });
  const first = await recovery.openMedia('one');
  const last = await recovery.openMedia('two');
  await first?.close();
  await first?.close();
  expect(closeMedia).toHaveBeenCalledOnce();
  recovery.recover(true, true);
  vi.advanceTimersByTime(60_000);
  recovery.recover(true, true);
  expect(channels[0].close).not.toHaveBeenCalled();
  await last?.close();
  expect(closeMedia).toHaveBeenCalledTimes(2);
  recovery.recover(true, true);
  vi.advanceTimersByTime(45_000);
  recovery.recover(true, true);
  expect(channels[0].close).toHaveBeenCalledOnce();
  recovery.close();
});

it.each(['opening', 'closing'])('does not block recovery after an abandoned media request hangs while %s',
  async stage => {
    const { options, create, channels, attach } = harness();
    const recovery = new NativePathRecovery(options, create, attach);
    const hang = () => new Promise<never>(() => {});
    channels[0].openMedia = stage === 'opening' ? hang : async () => ({
      endpoint: { urls: [], localAddress: 'local', remoteAddress: 'remote' },
      status: async () => ({ direct: true, ipv6: false }), close: hang,
    });
    const view = openNativeMedia(id => recovery.openMedia(id), 'view');
    expect(recovery.hasMedia).toBe(true);
    await vi.advanceTimersByTimeAsync(5_000);
    const closing = closeNativeMedia(await view);
    await vi.advanceTimersByTimeAsync(3_000);
    await closing;
    recovery.recover(true, true);
    vi.advanceTimersByTime(45_000);
    recovery.recover(true, true);
    expect(channels[0].close).toHaveBeenCalledOnce();
    recovery.close();
  });

it('bounds failed retries and stops retrying without signaling or a valid grant', () => {
  const test = harness(); test.create.mockImplementation(() => { throw new Error('offline'); });
  const recovery = new NativePathRecovery(test.options, test.create, test.attach);
  vi.advanceTimersByTime(4999); recovery.recover(true); expect(test.create).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(1); recovery.recover(false); expect(test.create).toHaveBeenCalledOnce();
  recovery.recover(true); expect(test.create).toHaveBeenCalledTimes(2);
  vi.setSystemTime(200_000); recovery.recover(true); expect(test.create).toHaveBeenCalledTimes(2);
  recovery.stop();
});

it('identifies failed EasyTier starts and retries without treating shutdown as a failure', () => {
  const test = harness(), attempts = new ConnectionAttempts();
  test.create.mockImplementationOnce(() => { throw new Error('offline'); });
  const recovery = new NativePathRecovery(test.options, test.create, test.attach, attempts);
  vi.advanceTimersByTime(5000); recovery.recover(true);
  test.channels[0].close();
  vi.mocked(test.channels[0].onClose).mock.calls[0][0]();
  vi.advanceTimersByTime(5000); recovery.recover(true);
  recovery.stop();
  vi.mocked(test.channels[1].onClose).mock.calls[0][0]();
  expect(attempts.snapshot().map(row => row.kind)).toEqual([
    'retry', 'negotiationFailed', 'retry', 'negotiationFailed', 'connecting',
  ]);
  expect(attempts.snapshot().every(row => row.transport === 'mesh')).toBe(true);
});

it('does not attach already closed channels and releases channels when attachment fails', () => {
  const test = harness();
  const closed = test.create(test.options); closed.close();
  test.create.mockReturnValueOnce(closed);
  const recovery = new NativePathRecovery(test.options, test.create, test.attach);
  expect(test.attach).not.toHaveBeenCalled();
  test.attach.mockImplementationOnce(() => { throw new Error('attach failed'); });
  vi.advanceTimersByTime(5000); recovery.recover(true);
  expect(test.channels[1].close).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(5000); recovery.recover(true);
  expect(test.attach).toHaveBeenCalledTimes(2);
  recovery.stop();
});

it('backs off repeated engine failures and recovers quickly after an open path goes away', () => {
  const test = harness();
  const recovery = new NativePathRecovery(test.options, test.create, test.attach);
  const restart = (ms: number) => {
    test.channels.at(-1)!.close();
    vi.advanceTimersByTime(ms);
    recovery.recover(true);
  };
  restart(5000); restart(5000); restart(5000);
  expect(test.create).toHaveBeenCalledTimes(3);
  restart(5000);
  expect(test.create).toHaveBeenCalledTimes(4);
  const healthy = test.channels.at(-1)!;
  vi.mocked(healthy.onOpen).mock.calls.at(-1)![0]();
  restart(5000);
  expect(test.create).toHaveBeenCalledTimes(5);
  recovery.stop();
});

it.each([true, false])('recovers native paths for desktop=%s while retaining the RTC peer', desktop => {
  const test = harness(); const createPeer = vi.fn(() => ({ offer: vi.fn(), accept: vi.fn(), close: vi.fn() }));
  const peer = new HotPeer({ desktop, sessionId: 'session', iceServers: [], nativeTraversal: test.options.config,
    createNativePath: test.create, createPeer, signal: vi.fn(), channel: vi.fn(), disconnected: vi.fn() });
  test.channels[0].close(); vi.advanceTimersByTime(5000); peer.recover(true, true);
  expect(test.create).toHaveBeenCalledTimes(2); expect(createPeer).toHaveBeenCalledOnce();
  peer.close(); vi.advanceTimersByTime(5000); peer.recover(true, true);
  expect(test.create).toHaveBeenCalledTimes(2);
});

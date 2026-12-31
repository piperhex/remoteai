import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ChatConnection, ConnectionEvents } from '../../../../shared/remote-chat/client/connection';
import { DesktopDirectUpgrade } from '../../../../shared/remote-desktop/directUpgrade';
import { DesktopIceExchange } from '../../../../shared/remote-desktop/iceExchange';
import { DEFAULT_SETTINGS, type DesktopSignal, type DesktopSignalReply,
  type WatchDesktopIce } from '../../../../shared/remote-desktop/protocol';
import { DesktopReceiver } from '../../../../shared/remote-desktop/receiver';
import { DesktopRelayStandby } from '../../../../shared/remote-desktop/relayStandby';
import { createDesktopViewer } from '../../../../shared/remote-desktop/viewerConnection';

const candidate = (name: string) => ({ candidate: name, sdpMid: '0' });
function fixture() {
  const peer = Object.assign(new EventTarget(), {
    connectionState: 'connecting', iceGatheringState: 'gathering', addIceCandidate: vi.fn(async () => {}),
  });
  const gather = (name?: string) => peer.dispatchEvent(Object.assign(new Event('icecandidate'),
    { candidate: name ? { toJSON: () => candidate(name) } : null }));
  const signal = vi.fn<(s: DesktopSignal) => Promise<DesktopSignalReply>>().mockResolvedValue({ candidates: [] });
  const stop = vi.fn(), failed = vi.fn(), watch = vi.fn<WatchDesktopIce>(() => stop);
  const options = { pc: peer as unknown as RTCPeerConnection, signal, watch, failed };
  return { peer, gather, signal, watch, options, stop, failed };
}
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it.each([{}, { directUpgrade: { generation: 3 } }, { relayStandby: { generation: 7 } }])(
  'sends the answer before the private watch and forwards only new local candidates for %j', async target => {
    const f = fixture();
    const exchange = new DesktopIceExchange({ ...f.options, target });
    let resolve!: (reply: DesktopSignalReply) => void;
    f.signal.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    f.gather('first');
    const answer = exchange.answer('answer');
    f.gather('second'); f.gather('third');
    expect(f.signal).toHaveBeenCalledOnce();
    expect(f.watch).not.toHaveBeenCalled();
    resolve({ candidates: [candidate('reply')] });
    await answer;
    await vi.advanceTimersByTimeAsync(0);
    expect(f.signal.mock.calls.map(([value]) => value.candidates)).toEqual([
      [candidate('first')], [candidate('second'), candidate('third')],
    ]);
    expect(f.signal.mock.calls[0][0].answer).toBe('answer');
    for (const key of ['directUpgrade', 'relayStandby'] as const) {
      const path = target[key];
      for (const [sent] of f.signal.mock.calls) expect(sent[key]).toEqual(path && { ...path, action: 'signal' });
    }
    const [path, receive] = f.watch.mock.calls[0];
    expect(path).toEqual(target);
    receive({ candidates: [candidate('push')] });
    f.gather();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(f.signal).toHaveBeenCalledTimes(2);
    expect(f.peer.addIceCandidate).toHaveBeenNthCalledWith(1, candidate('reply'));
    expect(f.peer.addIceCandidate).toHaveBeenNthCalledWith(2, candidate('push'));
    f.peer.connectionState = 'connected'; f.peer.dispatchEvent(new Event('connectionstatechange'));
    receive({ candidates: [candidate('late')] }); f.gather('late');
    exchange.close(); await vi.advanceTimersByTimeAsync(1000);
    expect(f.stop).toHaveBeenCalledOnce();
    expect(f.peer.addIceCandidate).toHaveBeenCalledTimes(2);
    expect(f.signal).toHaveBeenCalledTimes(2);
    expect(f.failed).not.toHaveBeenCalled();
  });

const paths = ['main', 'directUpgrade', 'relayStandby'] as const;
async function startLegacyPath(path: typeof paths[number], f: ReturnType<typeof fixture>) {
  const options = { createPeer: () => f.options.pc, signal: f.signal, failed: f.failed,
    iceServers: [{ urls: ['turn:relay', 'stun:direct'] }], activate: vi.fn() };
  if (path === 'main') {
    const receiver = new DesktopReceiver({ ...options, stats: vi.fn(), status: vi.fn(), stream: vi.fn(),
      client: { open: async () => ({ sdp: 'offer', iceServers: [] }), signal: (_, body) => f.signal(body),
        settings: vi.fn(), close: vi.fn(), diagnostic: vi.fn() } });
    await receiver.start(DEFAULT_SETTINGS);
    return () => receiver.stop();
  }
  if (path === 'directUpgrade') {
    const direct = new DesktopDirectUpgrade(options);
    direct.update({ connection: 'relay' });
    await vi.advanceTimersByTimeAsync(5000);
    return () => direct.close();
  }
  const relay = new DesktopRelayStandby(options);
  relay.update(true);
  return () => relay.close();
}

it.each(paths)(
  'receives a legacy %s candidate that arrives after the first end-of-gathering read', async path => {
    const f = fixture();
    const peer = Object.assign(f.peer, {
      iceGatheringState: 'complete', setRemoteDescription: vi.fn(), setLocalDescription: vi.fn(),
      createAnswer: vi.fn(async () => ({ sdp: 'answer' })), close: vi.fn(),
    });
    const signals: DesktopSignal[] = [];
    f.signal.mockImplementation(async body => {
      const probe = path === 'main' ? undefined : body[path];
      if (probe?.action === 'start') return { sdp: 'offer', generation: probe.generation, candidates: [] };
      signals.push(body);
      return { candidates: signals.length === 3 ? [candidate('late')] : [] };
    });
    const close = await startLegacyPath(path, f);
    await vi.advanceTimersByTimeAsync(500);
    expect(peer.addIceCandidate).toHaveBeenCalledExactlyOnceWith(candidate('late'));
    const target = path === 'main' ? {} : { [path]: { action: 'signal', generation: 1 } };
    expect(signals).toEqual([
      { ...target, answer: 'answer', candidates: [] }, { ...target, candidates: [] }, { ...target, candidates: [] },
    ]);
    expect(f.failed).not.toHaveBeenCalled();
    await close();
    expect(vi.getTimerCount()).toBe(0);
  });

it('bounds legacy negotiation from the answer even when the viewer never finishes gathering', async () => {
  const f = fixture(), started = Date.now();
  const times: number[] = [];
  f.signal.mockImplementation(async () => {
    times.push(Date.now() - started);
    return { candidates: times.length === 3 ? [candidate('delayed')] : [] };
  });
  const exchange = new DesktopIceExchange({ ...f.options, watch: undefined });
  await exchange.answer('answer');
  await vi.advanceTimersByTimeAsync(25_000);
  expect(times.slice(0, 4)).toEqual([0, 400, 1200, 2800]);
  expect(times.length).toBeLessThanOrEqual(15);
  expect(times.at(-1)).toBeGreaterThan(23_000);
  expect(times.at(-1)).toBeLessThan(25_000);
  expect(f.peer.addIceCandidate).toHaveBeenCalledExactlyOnceWith(candidate('delayed'));
  expect(vi.getTimerCount()).toBe(0);
  const count = times.length;
  f.gather(); await vi.advanceTimersByTimeAsync(60_000);
  expect(times).toHaveLength(count);
  exchange.close();
});

it('coalesces local sends and reads promptly after gathering without overlapping a slow signal', async () => {
  const f = fixture();
  const deadline = Date.now() + 25_000;
  const exchange = new DesktopIceExchange(f.options);
  await exchange.answer('answer');
  const unavailable = f.watch.mock.calls[0][2];
  unavailable();
  await vi.advanceTimersByTimeAsync(300);
  f.gather('early');
  await vi.advanceTimersByTimeAsync(200);
  expect(f.signal).toHaveBeenCalledTimes(2);
  expect(f.signal).toHaveBeenLastCalledWith({ candidates: [candidate('early')] });
  let resume!: (reply: DesktopSignalReply) => void;
  f.signal.mockReturnValueOnce(new Promise(resolve => { resume = resolve; }));
  f.peer.iceGatheringState = 'complete'; f.peer.dispatchEvent(new Event('icegatheringstatechange'));
  f.gather(); f.gather(); unavailable();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.signal).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(5000);
  expect(f.signal).toHaveBeenCalledTimes(3);
  f.gather('new'); resume({ candidates: [] });
  await vi.advanceTimersByTimeAsync(0);
  expect(f.signal).toHaveBeenLastCalledWith({ candidates: [candidate('new')] });
  await vi.advanceTimersByTimeAsync(400);
  expect(f.signal).toHaveBeenCalledTimes(5);
  await vi.advanceTimersByTimeAsync(799);
  expect(f.signal).toHaveBeenCalledTimes(5);
  await vi.advanceTimersByTimeAsync(1);
  expect(f.signal).toHaveBeenCalledTimes(6);
  await vi.advanceTimersByTimeAsync(deadline - Date.now());
  const count = f.signal.mock.calls.length;
  expect(count).toBeGreaterThan(5);
  expect(count).toBeLessThan(20);
  expect(vi.getTimerCount()).toBe(0);
  f.gather(); unavailable();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(f.signal).toHaveBeenCalledTimes(count);
  exchange.close();
  expect(f.stop).toHaveBeenCalledOnce();
});

it('ignores a pending legacy read failure after connecting and never restarts on a later disconnect', async () => {
  const f = fixture();
  f.watch.mockImplementation((_target, _receive, unavailable) => { unavailable(); return f.stop; });
  let reject!: (error: Error) => void;
  f.signal.mockResolvedValueOnce({ candidates: [] })
    .mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }));
  const exchange = new DesktopIceExchange(f.options);
  await exchange.answer('answer');
  expect(f.stop).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(400);
  expect(f.signal).toHaveBeenCalledTimes(2);
  for (const state of ['connected', 'disconnected']) {
    f.peer.connectionState = state;
    f.peer.dispatchEvent(new Event('connectionstatechange'));
  }
  reject(new Error('late failure'));
  f.gather();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(f.failed).not.toHaveBeenCalled();
  expect(f.signal).toHaveBeenCalledTimes(2);
  exchange.close();
});

it.each(['directUpgrade', 'relayStandby'] as const)(
  'isolates replaced legacy %s generations and stops reads at connection', async path => {
    const f = fixture();
    f.peer.iceGatheringState = 'complete';
    const create = (generation: number) => new DesktopIceExchange({
      ...f.options, watch: undefined, target: { [path]: { generation } },
    });
    let resume!: (reply: DesktopSignalReply) => void;
    f.signal.mockResolvedValueOnce({ candidates: [] })
      .mockReturnValueOnce(new Promise(resolve => { resume = resolve; }));
    const old = create(1);
    await old.answer('first'); await vi.advanceTimersByTimeAsync(0);
    old.close();
    const next = create(2);
    f.signal.mockResolvedValueOnce({ candidates: [candidate('wrong')], generation: 1 })
      .mockResolvedValueOnce({ candidates: [candidate('current')], generation: 2 });
    await next.answer('second'); resume({ candidates: [candidate('stale')], generation: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(f.peer.addIceCandidate).toHaveBeenCalledExactlyOnceWith(candidate('current'));
    f.peer.connectionState = 'connected'; f.peer.dispatchEvent(new Event('connectionstatechange'));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(f.signal).toHaveBeenCalledTimes(4);
    expect(vi.getTimerCount()).toBe(0);
    next.close();
  });

it('ignores late answers after teardown and closes the subscription on a failed local send', async () => {
  const f = fixture();
  const first = new DesktopIceExchange(f.options);
  const answer = first.answer('old');
  first.close();
  expect(await answer).toBe(false);
  expect(f.watch).not.toHaveBeenCalled();
  const second = new DesktopIceExchange(f.options);
  await second.answer('new');
  f.signal.mockRejectedValueOnce(new Error('lost'));
  f.gather('changed');
  await vi.advanceTimersByTimeAsync(100);
  expect(f.failed).toHaveBeenCalledOnce();
  expect(f.stop).toHaveBeenCalledOnce();
});

it('keeps standalone and assisted ICE events private to the current viewer and subscription', async () => {
  const request = vi.fn(async (_type: string, _body: Record<string, unknown>) => ({ watching: true }));
  let events!: ConnectionEvents;
  const viewer = createDesktopViewer(callbacks => {
    events = callbacks;
    return { request, start: vi.fn(), stop: vi.fn() } as unknown as ChatConnection;
  }, { ready: vi.fn(), mode: vi.fn(), error: vi.fn() });
  viewer.start(); events.ready();
  const receive = vi.fn();
  const stop = viewer.client.watchIce!('display', { directUpgrade: { generation: 9 } }, receive, vi.fn());
  const first = request.mock.calls[0][1];
  expect(first).toMatchObject({ operation: 'guiToolWatch', input: { operation: 'remoteDesktop',
    action: 'iceCandidates', id: 'display', directUpgrade: { generation: 9 } } });
  const data = { candidates: [candidate('push')] };
  const push = (watchId: unknown) => events.event({ method: 'guiTool/updated', params: { watchId, data } });
  events.mode('offline'); events.ready();
  const second = request.mock.calls[2][1];
  expect(second.watchId).not.toEqual(first.watchId);
  push(first.watchId); push(second.watchId); stop(); push(second.watchId);
  expect(receive).toHaveBeenCalledExactlyOnceWith(data);
  expect(request).toHaveBeenLastCalledWith('request', { operation: 'guiToolUnwatch', watchId: second.watchId });
  viewer.stop();
});

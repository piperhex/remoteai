import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ChatConnection, ConnectionEvents } from '../../../../shared/remote-chat/client/connection';
import { DesktopIceExchange } from '../../../../shared/remote-desktop/iceExchange';
import { createDesktopViewer } from '../../../../shared/remote-desktop/viewerConnection';
import type { DesktopSignal, DesktopSignalReply, WatchDesktopIce } from '../../../../shared/remote-desktop/protocol';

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

it('uses at most one end-of-gathering reconciliation for a legacy host', async () => {
  const f = fixture();
  const exchange = new DesktopIceExchange(f.options);
  await exchange.answer('answer');
  const unavailable = f.watch.mock.calls[0][2];
  unavailable();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(f.signal).toHaveBeenCalledOnce();
  f.peer.iceGatheringState = 'complete'; f.peer.dispatchEvent(new Event('icegatheringstatechange'));
  f.gather(); f.gather(); unavailable();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(f.signal).toHaveBeenCalledTimes(2);
  exchange.close();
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
